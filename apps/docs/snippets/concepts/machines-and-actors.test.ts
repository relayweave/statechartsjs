import {
  assign,
  createActor,
  createMachine,
  fromCallback,
  waitFor,
  type Clock,
} from "@relayweave/statecharts"
import { afterEach, expect, test, vi } from "vitest"
import {
  batchMachine,
  committedItems,
  createBatch,
  lifecycle,
  listen,
} from "./machines-and-actors"

import type { UnhandledActorError } from "@relayweave/statecharts"

/** Collects actor failures that nobody subscribed to, instead of printing them. */
function captureReports() {
  const reports: UnhandledActorError[] = []

  return {
    reports,
    reportError: (error: UnhandledActorError) => {
      reports.push(error)
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

class ManualClock implements Clock {
  private time = 0
  private nextId = 0
  private readonly jobs = new Map<number, { at: number; run: () => void }>()

  setTimeout(run: () => void, delay: number): unknown {
    const id = ++this.nextId

    this.jobs.set(id, { at: this.time + delay, run })

    return id
  }

  clearTimeout(id: unknown): void {
    if (typeof id === "number") this.jobs.delete(id)
  }

  get pending(): number {
    return this.jobs.size
  }

  advance(ms: number): void {
    const end = this.time + ms

    for (;;) {
      const due = [...this.jobs.entries()]
        .filter(([, job]) => job.at <= end)
        .toSorted((a, b) => a[1].at - b[1].at)[0]

      if (!due) break
      this.time = due[1].at
      this.jobs.delete(due[0])
      due[1].run()
    }

    this.time = end
  }
}

test("a machine is a definition: two actors from it never share state", () => {
  const first = createActor(batchMachine).start()
  const second = createActor(batchMachine).start()

  first.send({ type: "ADD", item: "a" })
  expect(first.getSnapshot().context.items).toEqual(["a"])
  expect(second.getSnapshot().context.items).toEqual([])
  expect(first.getSnapshot().context).not.toBe(second.getSnapshot().context)
  expect(batchMachine.id).toBe("batch")
})

test("creating a machine or an actor runs no actions; start does", () => {
  const log: string[] = []
  const machine = createMachine({
    context: { n: 0 },
    entry: [
      assign({ n: 5 }),
      () => {
        log.push("entry")
      },
    ],
  })

  const actor = createActor(machine)

  // The initial snapshot is computed, so entry assignments are already in it.
  expect(actor.getSnapshot().context).toEqual({ n: 5 })
  expect(log).toEqual([])
  actor.start().start()
  expect(log).toEqual(["entry"])
})

test("lifecycle: send before start is queued, start is idempotent, stop is final", () => {
  const { before, seen, last } = lifecycle()

  expect(before).toBe("active")
  expect(seen).toEqual([
    "active:",
    "active:early",
    "active:early,a",
    "stopped:early,a",
  ])
  expect(last.status).toBe("stopped")
  expect(last.context.items).toEqual(["early", "a"])
})

test("events sent before start are delivered in order after the initial effects, and a stop or completion discards the rest", () => {
  const actor = createActor(batchMachine)

  actor.send({ type: "ADD", item: "a" })
  actor.send({ type: "ADD", item: "b" })
  expect(actor.getSnapshot().context.items).toEqual([])
  expect(actor.getSnapshot().can({ type: "ADD", item: "c" })).toBe(true)
  actor.start()
  expect(actor.getSnapshot().context.items).toEqual(["a", "b"])

  const completing = createActor(batchMachine)

  completing.send({ type: "COMMIT" })
  completing.send({ type: "ADD", item: "late" })
  completing.start()
  expect(completing.getSnapshot().status).toBe("done")
  expect(completing.getSnapshot().context.items).toEqual([])

  const stopped = createActor(batchMachine)

  stopped.send({ type: "ADD", item: "a" })
  stopped.stop()
  stopped.start()
  expect(stopped.getSnapshot().status).toBe("stopped")
  expect(stopped.getSnapshot().context.items).toEqual([])
})

test("a stopped, completed or failed actor cannot be started again", () => {
  const { reports, reportError } = captureReports()

  const stopped = createActor(batchMachine, { reportError }).start().stop()

  stopped.start()
  stopped.send({ type: "ADD", item: "late" })
  expect(stopped.getSnapshot().status).toBe("stopped")
  expect(stopped.getSnapshot().context.items).toEqual([])

  const done = createActor(batchMachine, { reportError }).start()

  done.send({ type: "COMMIT" })
  done.stop()
  expect(done.getSnapshot().status).toBe("done")

  const failed = createActor(
    createMachine({
      entry: () => {
        throw new Error("boom")
      },
    }),
    { reportError },
  ).start()

  expect(failed.getSnapshot().status).toBe("error")
  failed.start()
  expect(failed.getSnapshot().status).toBe("error")
  expect(reports).toHaveLength(1)
})

test("status: output exists only after completion, error only after a failure", () => {
  const { reports, reportError } = captureReports()

  const actor = createActor(batchMachine, { reportError }).start()

  actor.send({ type: "ADD", item: "a" })
  expect(actor.getSnapshot().status).toBe("active")
  expect(actor.getSnapshot().output).toBeUndefined()
  actor.send({ type: "COMMIT" })
  expect(actor.getSnapshot().status).toBe("done")
  expect(actor.getSnapshot().output).toEqual({ items: ["a"] })
  expect(actor.getSnapshot().error).toBeUndefined()

  const stopped = createActor(batchMachine, { reportError }).start().stop()

  expect(stopped.getSnapshot().status).toBe("stopped")
  expect(stopped.getSnapshot().output).toBeUndefined()

  const failure = new Error("boom")
  const failed = createActor(
    createMachine({
      entry: () => {
        throw failure
      },
    }),
    { reportError },
  ).start()

  expect(failed.getSnapshot().status).toBe("error")
  expect(failed.getSnapshot().error).toBe(failure)
  expect(reports).toHaveLength(1)
})

test("snapshots are frozen, replaced on every event, and old ones stay valid", () => {
  const actor = createActor(batchMachine).start()
  const first = actor.getSnapshot()

  actor.send({ type: "ADD", item: "a" })
  const second = actor.getSnapshot()

  expect(second).not.toBe(first)
  expect(Object.isFrozen(first)).toBe(true)
  expect(first.context.items).toEqual([])
  expect(second.context.items).toEqual(["a"])
  expect(first.matches("collecting")).toBe(true)
  expect(Object.isFrozen(first.context)).toBe(true)
  expect(Object.isFrozen(first.context.items)).toBe(true)
})

test("an unhandled event keeps the snapshot, and a changing event replaces it", () => {
  const actor = createActor(batchMachine).start()
  const seen: unknown[] = []

  actor.subscribe((snapshot) => seen.push(snapshot))

  const before = actor.getSnapshot()

  expect(seen).toEqual([before])
  actor.send({ type: "UNKNOWN" } as never)
  expect(actor.getSnapshot()).toBe(before)
  expect(seen).toEqual([before])

  actor.send({ type: "ADD", item: "a" })
  expect(actor.getSnapshot()).not.toBe(before)
  expect(seen).toHaveLength(2)
  expect(seen[1]).toBe(actor.getSnapshot())

  actor.send({ type: "COMMIT" })

  const committed = actor.getSnapshot()

  expect(committed).not.toBe(seen[1])
  actor.send({ type: "ADD", item: "ignored" })
  expect(actor.getSnapshot()).toBe(committed)
  expect(seen).toHaveLength(3)
  expect(committed.context.items).toEqual(["a"])
})

test("subscribers registered before start hear nothing until start", () => {
  const actor = createActor(batchMachine)
  const seen: string[] = []

  actor.subscribe((snapshot) => seen.push(snapshot.status))
  expect(seen).toEqual([])
  actor.start()
  expect(seen).toEqual(["active"])
})

test("a subscriber added after start receives the current snapshot immediately", () => {
  const actor = createActor(batchMachine).start()

  actor.send({ type: "ADD", item: "a" })
  const seen: string[][] = []

  actor.subscribe((snapshot) => seen.push([...snapshot.context.items]))
  expect(seen).toEqual([["a"]])
  actor.send({ type: "ADD", item: "b" })
  expect(seen).toEqual([["a"], ["a", "b"]])
})

test("unsubscribe stops delivery", () => {
  const actor = createActor(batchMachine).start()
  const seen: unknown[] = []
  const subscription = actor.subscribe((snapshot) => seen.push(snapshot))

  subscription.unsubscribe()
  actor.send({ type: "ADD", item: "a" })
  expect(seen).toHaveLength(1)
})

test("completion delivers the final snapshot, then complete", () => {
  const actor = createActor(batchMachine).start()
  const calls: string[] = []

  actor.subscribe({
    next: (snapshot) => calls.push(`next:${snapshot.status}`),
    complete: () => calls.push("complete"),
    error: () => calls.push("error"),
  })
  actor.send({ type: "COMMIT" })
  expect(calls).toEqual(["next:active", "next:done", "complete"])

  const late: string[] = []

  actor.subscribe({
    next: (snapshot) => late.push(`next:${snapshot.status}`),
    complete: () => late.push("complete"),
  })
  expect(late).toEqual(["next:done", "complete"])
})

test("stop delivers the stopped snapshot, then complete", () => {
  const actor = createActor(batchMachine).start()
  const calls: string[] = []

  actor.subscribe({
    next: (snapshot) => calls.push(`next:${snapshot.status}`),
    complete: () => calls.push("complete"),
  })
  actor.stop()
  expect(calls).toEqual(["next:active", "next:stopped", "complete"])
})

test("failure delivers the error snapshot, then the error callback", () => {
  const failure = new Error("boom")
  const actor = createActor(
    createMachine({
      initial: "a",
      states: {
        a: {
          on: {
            GO: {
              actions: () => {
                throw failure
              },
            },
          },
        },
      },
    }),
  ).start()
  const calls: unknown[] = []

  actor.subscribe({
    next: (snapshot) => calls.push(`next:${snapshot.status}`),
    error: (error) => calls.push(error),
    complete: () => calls.push("complete"),
  })
  actor.send({ type: "GO" })
  expect(calls).toEqual(["next:active", "next:error", failure])
})

test("a subscriber that throws is reported to the host and affects nobody else", () => {
  const reported: (() => void)[] = []

  vi.stubGlobal("queueMicrotask", (callback: () => void) => {
    reported.push(callback)
  })
  const failure = new Error("consumer failure")
  const actor = createActor(batchMachine)
  const seen: number[] = []

  actor.subscribe(() => {
    throw failure
  })
  actor.subscribe((snapshot) => seen.push(snapshot.context.items.length))
  actor.start()
  actor.send({ type: "ADD", item: "a" })
  expect(seen).toEqual([0, 1])
  expect(actor.getSnapshot().status).toBe("active")
  expect(reported).toHaveLength(2)
  expect(reported[0]).toThrow(failure)
})

test("emitted events reach listeners during the step, before the new snapshot is published", () => {
  expect(listen()).toEqual({ counts: [1, 2], items: ["a", "b", "c"] })

  const actor = createActor(batchMachine)
  const order: string[] = []

  actor.on("itemAdded", () =>
    order.push(
      `emitted (getSnapshot: ${actor.getSnapshot().context.items.length})`,
    ),
  )
  actor.subscribe((snapshot) =>
    order.push(`snapshot (${snapshot.context.items.length})`),
  )
  actor.start()
  actor.send({ type: "ADD", item: "a" })
  expect(order).toEqual([
    "snapshot (0)",
    "emitted (getSnapshot: 0)",
    "snapshot (1)",
  ])
})

test("a listener added late does not see earlier emissions", () => {
  const actor = createActor(batchMachine).start()

  actor.send({ type: "ADD", item: "a" })
  const counts: number[] = []

  actor.on("itemAdded", (added) => counts.push(added.count))
  expect(counts).toEqual([])
  actor.send({ type: "ADD", item: "b" })
  expect(counts).toEqual([2])
})

test("waitFor resolves with the matching snapshot and its typed output", async () => {
  const actor = createBatch().start()
  const pending = committedItems(actor)

  actor.send({ type: "ADD", item: "a" })
  actor.send({ type: "COMMIT" })
  await expect(pending).resolves.toEqual(["a"])
})

test("waitFor checks the current snapshot first, even for an unstarted actor", async () => {
  const actor = createBatch()
  const snapshot = await waitFor(actor, (current) =>
    current.matches("collecting"),
  )

  expect(snapshot).toBe(actor.getSnapshot())
})

test("waitFor never starts the actor it observes", async () => {
  const clock = new ManualClock()
  const actor = createBatch()
  const pending = committedItems(actor, { timeout: 100, clock })

  actor.send({ type: "COMMIT" }) // dropped: the actor was never started
  expect(actor.getSnapshot().value).toBe("collecting")
  clock.advance(100)
  await expect(pending).rejects.toThrow("Timeout of 100 ms exceeded")
  expect(actor.getSnapshot().status).toBe("active")
})

test("waitFor rejects when the actor ends without matching, and resolves when the match is the end", async () => {
  const stopped = createBatch().start()
  const pending = committedItems(stopped)

  stopped.stop()
  await expect(pending).rejects.toThrow(
    "Actor terminated without satisfying predicate",
  )

  const completed = createBatch().start()
  const matched = committedItems(completed)

  completed.send({ type: "COMMIT" })
  await expect(matched).resolves.toEqual([])
})

test("waitFor rejects with the actor's own error", async () => {
  const failure = new Error("boom")
  const actor = createActor(
    createMachine({
      initial: "a",
      states: {
        a: {
          on: {
            GO: {
              actions: () => {
                throw failure
              },
            },
          },
        },
      },
    }),
  ).start()
  const pending = waitFor(actor, (snapshot) => snapshot.matches("never"))

  actor.send({ type: "GO" })
  await expect(pending).rejects.toBe(failure)
})

test("waitFor timeouts are measured on the clock you inject, and aborting cancels only the wait", async () => {
  const clock = new ManualClock()
  const actor = createBatch().start()
  const controller = new AbortController()
  const pending = committedItems(actor, {
    timeout: 1000,
    clock,
    signal: controller.signal,
  })

  expect(clock.pending).toBe(1)
  controller.abort(new Error("navigated away"))
  await expect(pending).rejects.toThrow("navigated away")
  expect(clock.pending).toBe(0)
  expect(actor.getSnapshot().status).toBe("active")
})

test("a predicate that throws rejects the wait without failing the actor", async () => {
  const actor = createBatch().start()
  const failure = new Error("bad predicate")

  await expect(
    waitFor(actor, () => {
      throw failure
    }),
  ).rejects.toBe(failure)
  expect(actor.getSnapshot().status).toBe("active")
})

test("stop releases the services the active states own", () => {
  let disposed = 0
  const actor = createActor(
    createMachine({
      initial: "watching",
      states: {
        watching: {
          invoke: {
            src: fromCallback<never, void>(() => () => {
              disposed++
            }),
          },
        },
      },
    }),
  ).start()

  expect(disposed).toBe(0)
  actor.stop()
  expect(disposed).toBe(1)
  actor.stop()
  expect(disposed).toBe(1)
})

test("effects: false runs guards and assignments but no actions or services", () => {
  const log: string[] = []
  const actor = createActor(
    createMachine({
      context: { n: 0 },
      initial: "a",
      entry: () => {
        log.push("entry action")
      },
      states: {
        a: {
          invoke: {
            src: fromCallback<never, void>(() => {
              log.push("service")
            }),
          },
          on: {
            GO: { actions: [assign({ n: 1 }), () => log.push("action")] },
          },
        },
      },
    }),
    { effects: false },
  ).start()

  actor.send({ type: "GO" })
  expect(actor.getSnapshot().context.n).toBe(1)
  expect(log).toEqual([])
})

test("an ended actor ignores events and replays its ending to late subscribers", () => {
  const { reports, reportError } = captureReports()

  const done = createActor(batchMachine, { reportError }).start()

  done.send({ type: "COMMIT" })
  done.send({ type: "ADD", item: "late" })
  expect(done.getSnapshot().context.items).toEqual([])

  const stopped = createActor(batchMachine, { reportError }).start().stop()
  const stoppedCalls: string[] = []

  stopped.subscribe({
    next: (snapshot) => stoppedCalls.push(`next:${snapshot.status}`),
    complete: () => stoppedCalls.push("complete"),
  })
  expect(stoppedCalls).toEqual(["next:stopped", "complete"])

  const failure = new Error("boom")
  const failed = createActor(
    createMachine({
      entry: () => {
        throw failure
      },
    }),
    { reportError },
  ).start()
  const failedCalls: unknown[] = []

  failed.subscribe({
    next: (snapshot) => failedCalls.push(`next:${snapshot.status}`),
    error: (error) => failedCalls.push(error),
  })
  expect(failedCalls).toEqual(["next:error", failure])
  failed.send({ type: "ANY" })
  expect(failed.getSnapshot().status).toBe("error")
  expect(reports).toHaveLength(1)
})
