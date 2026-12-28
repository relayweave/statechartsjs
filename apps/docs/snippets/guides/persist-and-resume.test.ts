import { createActor, restoreActor } from "@relayweave/statecharts"
import type { Clock } from "@relayweave/statecharts"
import { expect, test } from "vitest"
import {
  decodeDraftContext,
  draftMachine,
  keepDraftCheckpoint,
  resumeDraft,
} from "./persist-and-resume"

const rethrow = (error: unknown): never => {
  throw error
}

class MemoryStorage {
  readonly items = new Map<string, string>()
  getItem(key: string): string | null {
    return this.items.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value)
  }
  removeItem(key: string): void {
    this.items.delete(key)
  }
}

class ManualClock implements Clock {
  time = 0
  private next = 0
  private readonly jobs = new Map<number, { at: number; run: () => void }>()
  now(): number {
    return this.time
  }
  setTimeout(run: () => void, delay: number): unknown {
    this.jobs.set(++this.next, { at: this.time + delay, run })

    return this.next
  }
  clearTimeout(id: unknown): void {
    this.jobs.delete(id as number)
  }
  advance(ms: number): void {
    this.time += ms

    for (const [id, job] of this.jobs) {
      if (job.at <= this.time) {
        this.jobs.delete(id)
        job.run()
      }
    }
  }
}

test("a checkpoint is written after every settled snapshot and cleared on completion", () => {
  const storage = new MemoryStorage()
  const actor = createActor(draftMachine)

  keepDraftCheckpoint(actor, storage, rethrow)
  actor.start()
  actor.send({ type: "EDIT", title: "Release notes" })

  const saved = JSON.parse(storage.getItem("draft-checkpoint")!)

  expect(saved.machine).toMatchObject({ id: "draft", version: "1" })
  expect(saved.state.context).toEqual({
    title: "Release notes",
    operationId: "",
  })

  actor.stop()
  expect(storage.getItem("draft-checkpoint")).not.toBeNull()

  const finished = createActor(draftMachine)

  keepDraftCheckpoint(finished, storage, rethrow)
  finished.start()
  finished.send({ type: "SAVE", operationId: "op-1" })
  expect(storage.getItem("draft-checkpoint")).not.toBeNull()

  return Promise.resolve()
    .then(() => Promise.resolve())
    .then(() => {
      expect(finished.getSnapshot().status).toBe("done")
      expect(storage.getItem("draft-checkpoint")).toBeNull()
    })
})

test("a restored actor continues in the saved state with the saved context", () => {
  const storage = new MemoryStorage()
  const first = createActor(draftMachine)

  keepDraftCheckpoint(first, storage, rethrow)
  first.start()
  first.send({ type: "EDIT", title: "Release notes" })
  first.stop()

  const resumed = resumeDraft(storage)

  if (resumed.kind !== "restored") throw new Error("expected a checkpoint")
  const snapshot = resumed.actor.getSnapshot()

  expect(snapshot.value).toBe("editing")
  expect(snapshot.context.title).toBe("Release notes")
  resumed.actor.stop()
})

test("no stored checkpoint means a fresh start is the caller's decision", () => {
  expect(resumeDraft(new MemoryStorage())).toEqual({ kind: "fresh" })
})

test("a pending save restarts only when the policy approves it", async () => {
  const storage = new MemoryStorage()
  const first = createActor(draftMachine)

  keepDraftCheckpoint(first, storage, rethrow)
  first.start()
  first.send({ type: "SAVE", operationId: "op-1" })
  expect(first.getSnapshot().value).toBe("saving")
  first.stop()

  const resumed = resumeDraft(storage)

  if (resumed.kind !== "restored") throw new Error("expected a checkpoint")
  expect(resumed.actor.getSnapshot().value).toBe("saving")
  await Promise.resolve()
  await Promise.resolve()
  expect(resumed.actor.getSnapshot().value).toBe("saved")
  resumed.actor.stop()

  // Same checkpoint, but the policy refuses: construction throws.
  const persisted: unknown = JSON.parse(storage.getItem("draft-checkpoint")!)

  expect(() =>
    restoreActor(draftMachine, {
      snapshot: persisted,
      restore: {
        context: decodeDraftContext,
        restartInvocations: () => false,
      },
    }),
  ).toThrow(/explicit restart approval/)
  expect(() =>
    restoreActor(draftMachine, {
      snapshot: persisted,
      restore: { context: decodeDraftContext },
    }),
  ).toThrow(/explicit restart approval/)
})

test("an invalid context fails restoration instead of starting a fresh actor", () => {
  const storage = new MemoryStorage()
  const first = createActor(draftMachine).start()
  const persisted = JSON.parse(JSON.stringify(first.getPersistedSnapshot()))

  first.stop()
  persisted.state.context = { title: 42, operationId: "" }
  storage.setItem("draft-checkpoint", JSON.stringify(persisted))

  expect(() => resumeDraft(storage)).toThrow(/Invalid draft context/)
})

test("a checkpoint from another machine version is rejected", () => {
  const first = createActor(draftMachine).start()
  const persisted = JSON.parse(JSON.stringify(first.getPersistedSnapshot()))

  first.stop()
  persisted.machine.version = "0"
  const storage = new MemoryStorage()

  storage.setItem("draft-checkpoint", JSON.stringify(persisted))
  expect(() => resumeDraft(storage)).toThrow(/version/i)
})

test("timers resume with their remaining delay, not the elapsed wall time", () => {
  const storage = new MemoryStorage()
  const clock = new ManualClock()
  const first = createActor(draftMachine, { clock })

  keepDraftCheckpoint(first, storage, rethrow)
  first.start()
  clock.advance(4_000)
  first.send({ type: "EDIT", title: "x" })
  first.stop()

  // Downtime is not charged: a new clock starts at zero.
  const resumedClock = new ManualClock()
  const resumed = resumeDraft(storage, resumedClock)

  if (resumed.kind !== "restored") throw new Error("expected a checkpoint")
  resumedClock.advance(5_999)
  expect(resumed.actor.getSnapshot().value).toBe("editing")
  resumedClock.advance(1)
  expect(resumed.actor.getSnapshot().value).toBe("expired")
})

test("a finished checkpoint restores as finished and is not revived", async () => {
  const first = createActor(draftMachine).start()

  first.send({ type: "SAVE", operationId: "op-1" })
  await Promise.resolve()
  await Promise.resolve()
  expect(first.getSnapshot().status).toBe("done")

  const restored = restoreActor(draftMachine, {
    snapshot: JSON.parse(JSON.stringify(first.getPersistedSnapshot())),
    restore: { context: decodeDraftContext },
  }).start()

  expect(restored.getSnapshot().status).toBe("done")
  expect(restored.getSnapshot().value).toBe("saved")
})

test("a subscriber that sends an event first does not break the checkpoint write", () => {
  const storage = new MemoryStorage()
  const errors: unknown[] = []
  const actor = createActor(draftMachine)

  actor.subscribe((snapshot) => {
    if (snapshot.context.title === "")
      actor.send({ type: "EDIT", title: "Auto" })
  })
  keepDraftCheckpoint(actor, storage, (error) => errors.push(error))
  actor.start()

  const saved = JSON.parse(storage.getItem("draft-checkpoint")!)

  expect(errors).toEqual([])
  expect(saved.state.context.title).toBe("Auto")
  actor.stop()
})

test("storage failures go to onError and the actor keeps running", () => {
  const quota = new Error("quota exceeded")
  const errors: unknown[] = []
  const actor = createActor(draftMachine)

  keepDraftCheckpoint(
    actor,
    {
      setItem() {
        throw quota
      },
      removeItem() {},
    },
    (error) => errors.push(error),
  )
  actor.start()
  actor.send({ type: "EDIT", title: "Still running" })
  expect(errors).toEqual([quota, quota])
  expect(actor.getSnapshot().context.title).toBe("Still running")
  actor.stop()
})

test("unsubscribing ends persistence", () => {
  const storage = new MemoryStorage()
  const actor = createActor(draftMachine)
  const persistence = keepDraftCheckpoint(actor, storage, rethrow)

  actor.start()
  persistence.unsubscribe()
  actor.send({ type: "EDIT", title: "Not stored" })
  expect(
    JSON.parse(storage.getItem("draft-checkpoint")!).state.context.title,
  ).toBe("")
  actor.stop()
})
