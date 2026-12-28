import {
  createActor,
  createMachine,
  fromCallback,
  restoreActor,
} from "@relayweave/statecharts"
import { expect, test } from "vitest"
import {
  createPriceMachine,
  createUploadMachine,
  decodeUploadContext,
  keepCheckpointCurrent,
  restoreUpload,
  takeCheckpoint,
  type UploadRequest,
} from "./persistence"
import { ManualClock } from "./time-and-delays"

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

const decodeEmpty = () => ({})

async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve()
}

function harness() {
  const calls: {
    input: { file: string }
    signal: AbortSignal
    result: PromiseWithResolvers<{ receipt: string }>
  }[] = []
  const audit: string[] = []
  const upload: UploadRequest = (input, signal) => {
    const result = Promise.withResolvers<{ receipt: string }>()

    calls.push({ input, signal, result })

    return result.promise
  }

  return {
    calls,
    audit,
    clock: new ManualClock(),
    machine: createUploadMachine(upload, (line) => audit.push(line)),
  }
}

test("a checkpoint is plain JSON: machine identity, state, invocations and timers", () => {
  const { clock, machine } = harness()
  const stored = takeCheckpoint(machine, clock)
  const checkpoint = JSON.parse(stored) as Record<string, unknown>

  expect(Object.keys(checkpoint).toSorted()).toEqual([
    "invocations",
    "machine",
    "state",
    "timers",
    "version",
  ])
  expect(checkpoint).toMatchObject({
    version: 1,
    machine: { id: "upload", version: "1" },
    state: {
      active: ["upload", "upload.uploading"],
      status: "active",
      context: { file: "report.pdf", receipt: null },
    },
    invocations: [
      {
        id: "upload",
        ownerId: "upload.uploading",
        src: "upload",
        logicType: "promise",
        input: { file: "report.pdf" },
      },
    ],
    timers: [{ ownerId: "upload.uploading", remaining: 10_000 }],
  })
})

test("restoring resumes the state without replaying entry actions or starting work", () => {
  const { clock, machine, audit, calls } = harness()
  const stored = takeCheckpoint(machine, clock)

  expect(audit).toEqual(["entered uploading"])
  expect(calls).toHaveLength(1)

  const restored = restoreUpload(machine, stored, clock)

  expect(restored.getSnapshot().matches("uploading")).toBe(true)
  expect(restored.getSnapshot().context.file).toBe("report.pdf")
  // Construction validates and decodes; nothing has started yet.
  expect(calls).toHaveLength(1)
  expect(clock.pending).toBe(0)

  restored.start()
  expect(audit).toEqual(["entered uploading"]) // no replay
  restored.stop()
})

test("an approved pending service restarts with its saved input, and the old result is ignored", async () => {
  const { clock, machine, calls } = harness()
  const stored = takeCheckpoint(machine, clock)
  const restored = restoreUpload(machine, stored, clock).start()

  expect(calls).toHaveLength(2)
  expect(calls[1]?.input).toEqual({ file: "report.pdf" })
  expect(calls[0]?.signal.aborted).toBe(true) // the old actor's request was stopped

  calls[0]?.result.resolve({ receipt: "from the old actor" })
  await settle()
  expect(restored.getSnapshot().matches("uploading")).toBe(true)

  calls[1]?.result.resolve({ receipt: "r-2" })
  await settle()
  expect(restored.getSnapshot().status).toBe("done")
  expect(restored.getSnapshot().context.receipt).toBe("r-2")
})

test("without approval the checkpoint is rejected and nothing is restarted", () => {
  const { clock, machine, calls } = harness()
  const stored = takeCheckpoint(machine, clock)
  const snapshot = JSON.parse(stored) as unknown

  expect(() =>
    restoreActor(machine, {
      snapshot,
      clock,
      restore: { context: decodeUploadContext },
    }),
  ).toThrow(/explicit restart approval/)
  expect(() =>
    restoreActor(machine, {
      snapshot,
      clock,
      restore: {
        context: decodeUploadContext,
        restartInvocations: () => false,
      },
    }),
  ).toThrow(/explicit restart approval/)
  expect(calls).toHaveLength(1)
})

test("the approval policy sees the saved invocation and the decoded root context", () => {
  const { clock, machine } = harness()
  const stored = takeCheckpoint(machine, clock)
  const seen: unknown[] = []

  restoreActor(machine, {
    snapshot: JSON.parse(stored) as unknown,
    clock,
    restore: {
      context: decodeUploadContext,
      restartInvocations: (invocation, context) => {
        seen.push(invocation, context)

        return true
      },
    },
  })

  expect(seen).toEqual([
    {
      path: ["upload"],
      id: "upload",
      src: "upload",
      logicType: "promise",
      input: { file: "report.pdf" },
    },
    { file: "report.pdf", receipt: null },
  ])
})

test("timers resume with the time that remained; time spent offline is not charged", () => {
  const { clock, machine } = harness()
  const first = createActor(machine, { clock }).start()

  first.send({ type: "START" })
  clock.advance(4_000)
  const stored = JSON.stringify(first.getPersistedSnapshot())

  expect(JSON.parse(stored).timers[0].remaining).toBe(6_000)
  first.stop()
  clock.advance(1_000_000) // the app was closed for a long time

  const restored = restoreUpload(machine, stored, clock).start()

  clock.advance(5_999)
  expect(restored.getSnapshot().matches("uploading")).toBe(true)
  clock.advance(1)
  expect(restored.getSnapshot().value).toBe("failed")
})

test("a timer that already fired is not armed again", () => {
  const { clock, machine } = harness()
  const first = createActor(machine, { clock }).start()

  first.send({ type: "START" })
  clock.advance(10_000)
  expect(first.getSnapshot().value).toBe("failed")
  const checkpoint = first.getPersistedSnapshot()

  expect(checkpoint.timers).toEqual([])
  expect(checkpoint.invocations).toEqual([])
})

test("checkpoints are validated before anything runs", () => {
  const { clock, machine, calls } = harness()
  const stored = JSON.parse(takeCheckpoint(machine, clock)) as {
    state: { context: unknown }
  }
  const restoring = (snapshot: unknown) =>
    restoreActor(machine, {
      snapshot,
      clock,
      restore: {
        context: decodeUploadContext,
        restartInvocations: () => true,
      },
    })

  // The decoder rejects context that does not match the application's schema.
  expect(() =>
    restoring({ ...stored, state: { ...stored.state, context: { file: 1 } } }),
  ).toThrow(/Invalid upload context/)

  // An unknown checkpoint protocol version is rejected.
  expect(() => restoring({ ...stored, version: 99 })).toThrow(/version/)

  // Unknown fields are rejected rather than ignored.
  expect(() => restoring({ ...stored, injected: true })).toThrow(
    /unsupported field/,
  )
  expect(calls).toHaveLength(1)
})

test("a checkpoint only fits the machine version and structure that wrote it", () => {
  const restore = { context: decodeEmpty }
  const v1 = createMachine({
    id: "doc",
    version: "1",
    initial: "a",
    states: { a: { on: { NEXT: "b" } }, b: {} },
  })
  const snapshot = createActor(v1).start().getPersistedSnapshot()
  const v2 = createMachine({
    id: "doc",
    version: "2",
    initial: "a",
    states: { a: { on: { NEXT: "b" } }, b: {} },
  })
  const editedWithoutBump = createMachine({
    id: "doc",
    version: "1",
    initial: "a",
    states: { a: { on: { NEXT: "a" } }, b: {} },
  })

  expect(() => restoreActor(v2, { snapshot, restore })).toThrow(/mismatch/)
  expect(() => restoreActor(editedWithoutBump, { snapshot, restore })).toThrow(
    /definition mismatch/,
  )
  expect(restoreActor(v1, { snapshot, restore }).getSnapshot().value).toBe("a")
})

test("a machine without a version cannot be checkpointed", () => {
  const actor = createActor(createMachine({})).start()

  expect(() => actor.getPersistedSnapshot()).toThrow(/machine\.version/)
  actor.stop()
})

test("checkpoints reject context that JSON would change", () => {
  const actor = createActor(
    createMachine({ version: "1", context: () => ({ at: new Date(0) }) }),
  ).start()

  expect(() => actor.getPersistedSnapshot()).toThrow(/class instances/)
  actor.stop()
})

test("a checkpoint can be taken between events but not inside an action", () => {
  const taken: unknown[] = []
  const machine = createMachine({
    version: "1",
    initial: "a",
    states: {
      a: {
        on: {
          PING: {
            target: "b",
            actions: () => {
              expect(() => actor.getPersistedSnapshot()).toThrow(/quiescent/)
            },
          },
        },
      },
      b: { on: { IGNORED: {} } },
    },
  })
  const actor = createActor(machine)

  expect(() => actor.getPersistedSnapshot()).toThrow(/started, quiescent/)
  actor.subscribe(() => taken.push(actor.getPersistedSnapshot()))
  actor.start()
  actor.send({ type: "PING" })
  expect(taken).toHaveLength(2)
  // An event that changes nothing publishes nothing, so no checkpoint is taken.
  actor.send({ type: "IGNORED" })
  expect(taken).toHaveLength(2)
  actor.stop()
})

test("a restored finished or stopped actor stays finished or stopped", async () => {
  const { clock, machine, calls } = harness()
  const finished = createActor(machine, { clock }).start()

  finished.send({ type: "START" })
  calls[0]?.result.resolve({ receipt: "r-1" })
  await settle()
  const checkpoint = JSON.stringify(finished.getPersistedSnapshot())
  const restored = restoreUpload(machine, checkpoint, clock).start()

  expect(restored.getSnapshot().status).toBe("done")
  expect(restored.getSnapshot().context.receipt).toBe("r-1")
  expect(calls).toHaveLength(1) // the service is not run again

  const stopped = createActor(machine, { clock }).start().stop()
  const again = restoreUpload(
    machine,
    JSON.stringify(stopped.getPersistedSnapshot()),
    clock,
  ).start()

  expect(again.getSnapshot().status).toBe("stopped")
})

test("an invoked child machine resumes where it was, and needs its own context decoder", () => {
  const clock = new ManualClock()
  const child = createMachine({
    id: "child",
    version: "1",
    initial: "waiting",
    states: {
      waiting: { after: { 100: "complete" } },
      complete: { type: "final" },
    },
  })
  const parent = createMachine({
    id: "parent",
    version: "1",
    initial: "running",
    states: {
      running: { invoke: { id: "nested", src: child, onDone: "done" } },
      done: { type: "final" },
    },
  })
  const first = createActor(parent, { clock }).start()

  clock.advance(40)
  const snapshot = JSON.parse(
    JSON.stringify(first.getPersistedSnapshot()),
  ) as unknown

  first.stop()
  expect(() =>
    restoreActor(parent, {
      snapshot,
      clock,
      restore: { context: decodeEmpty },
    }),
  ).toThrow(/childContext/)
  const restored = restoreActor(parent, {
    snapshot,
    clock,
    restore: { context: decodeEmpty, childContext: decodeEmpty },
  }).start()

  clock.advance(59)
  expect(restored.getSnapshot().matches("running")).toBe(true)
  clock.advance(1)
  expect(restored.getSnapshot().status).toBe("done")
})

test("context that JSON would alter is rejected, not stored lossily", () => {
  const unsafe: [RegExp, () => unknown][] = [
    [/JSON-safe/, () => ({ run: () => 1 })],
    [/JSON-safe/, () => ({ value: undefined })],
    [/JSON-safe/, () => ({ value: Number.NaN })],
    [/class instances/, () => ({ value: new Map() })],
    [
      /cyclic/,
      () => {
        const loop: Record<string, unknown> = {}

        loop.self = loop

        return loop
      },
    ],
  ]

  for (const [message, context] of unsafe) {
    const actor = createActor(createMachine({ version: "1", context })).start()

    expect(() => actor.getPersistedSnapshot()).toThrow(message)
    actor.stop()
  }
})

test("impossible configurations are rejected before anything runs", () => {
  const { clock, machine, calls } = harness()
  const stored = JSON.parse(takeCheckpoint(machine, clock)) as {
    state: Record<string, unknown>
    timers: Record<string, unknown>[]
  }
  const restoring = (snapshot: unknown) =>
    restoreActor(machine, {
      snapshot,
      clock,
      restore: { context: decodeUploadContext, restartInvocations: () => true },
    })

  expect(() =>
    restoring({
      ...stored,
      state: { ...stored.state, active: ["upload", "upload.missing"] },
    }),
  ).toThrow(/active/)
  expect(() =>
    restoring({
      ...stored,
      timers: [{ id: "unknown", ownerId: "upload.uploading", remaining: 5 }],
    }),
  ).toThrow(/timer/)
  expect(calls).toHaveLength(1)
})

test("a failed actor restores as failed", () => {
  const { reports, reportError } = captureReports()

  const machine = createMachine({
    version: "1",
    entry: () => {
      throw new RangeError("failed")
    },
  })
  const failed = createActor(machine, { reportError }).start()
  const restored = restoreActor(machine, {
    reportError,
    snapshot: JSON.parse(
      JSON.stringify(failed.getPersistedSnapshot()),
    ) as unknown,
    restore: { context: () => ({}) },
  }).start()

  expect(restored.getSnapshot().status).toBe("error")
  expect(reports).toHaveLength(1)
})

test("a child machine without a version cannot be checkpointed", () => {
  const child = createMachine({ id: "child", after: { 100: {} } })
  const parent = createMachine({
    id: "parent",
    version: "1",
    invoke: { id: "nested", src: child },
  })
  const actor = createActor(parent, { clock: new ManualClock() }).start()

  expect(() => actor.getPersistedSnapshot()).toThrow(/version/)
  actor.stop()
})

test("a service cleanup callback cannot take a checkpoint either", () => {
  let attempt: unknown
  let actor: ReturnType<typeof createActor> | undefined
  const stream = fromCallback<never, void>(() => () => {
    try {
      actor?.getPersistedSnapshot()
    } catch (error) {
      attempt = error
    }
  })
  const machine = createMachine({
    version: "1",
    initial: "live",
    states: {
      live: { invoke: { src: stream }, on: { LEAVE: "gone" } },
      gone: {},
    },
  })

  actor = createActor(machine).start()
  actor.send({ type: "LEAVE" })
  expect(String(attempt)).toMatch(/quiescent/)
})

// Combining a checkpoint with `input` is a type error; this is never called.
export function inputCannotAccompanyASnapshot(): void {
  const { machine } = harness()

  restoreActor(machine, {
    snapshot: {},
    restore: { context: decodeUploadContext },
    // @ts-expect-error input and snapshot are mutually exclusive
    input: {},
  })
}

function memoryStore() {
  const values = new Map<string, string>()

  return {
    values,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  }
}

test("a subscriber that checkpoints throws when an earlier subscriber sent an event first", () => {
  const errors: unknown[] = []
  const { machine, clock } = harness()
  const actor = createActor(machine, { clock })

  actor.subscribe((snapshot) => {
    if (snapshot.matches("idle")) actor.send({ type: "START" })
  })
  actor.subscribe(() => {
    try {
      actor.getPersistedSnapshot()
    } catch (error) {
      errors.push(error)
    }
  })
  actor.start()
  expect(errors).toHaveLength(1)
  expect(String(errors[0])).toMatch(/quiescent/)
  actor.stop()
})

test("persistCheckpoints writes the settled state even when an earlier subscriber sends", () => {
  const { machine, clock } = harness()
  const actor = createActor(machine, { clock })
  const store = memoryStore()
  const errors: unknown[] = []

  actor.subscribe((snapshot) => {
    if (snapshot.matches("idle")) actor.send({ type: "START" })
  })
  keepCheckpointCurrent(actor, store, (error) => errors.push(error))
  actor.start()
  expect(errors).toEqual([])

  const stored = JSON.parse(store.values.get("upload")!) as {
    state: { active: string[] }
  }

  expect(stored.state.active).toEqual(["upload", "upload.uploading"])
  actor.stop()
})

test("persistCheckpoints keeps the checkpoint on stop, clears it on done and reports failures", async () => {
  const stopped = harness()
  const stoppedActor = createActor(stopped.machine, { clock: stopped.clock })
  const stoppedStore = memoryStore()

  keepCheckpointCurrent(stoppedActor, stoppedStore, () => {})
  stoppedActor.start().send({ type: "START" })
  stoppedActor.stop()
  expect(stoppedStore.values.has("upload")).toBe(true)

  const finished = harness()
  const finishedActor = createActor(finished.machine, { clock: finished.clock })
  const finishedStore = memoryStore()

  keepCheckpointCurrent(finishedActor, finishedStore, () => {})
  finishedActor.start().send({ type: "START" })
  expect(finishedStore.values.has("upload")).toBe(true)
  finished.calls[0]!.result.resolve({ receipt: "r-1" })
  await settle()
  expect(finishedActor.getSnapshot().status).toBe("done")
  expect(finishedStore.values.has("upload")).toBe(false)

  const failing = harness()
  const failures: unknown[] = []
  const quota = new Error("quota exceeded")
  const failingActor = createActor(failing.machine, { clock: failing.clock })

  keepCheckpointCurrent(
    failingActor,
    {
      setItem() {
        throw quota
      },
      removeItem() {},
    },
    (error) => failures.push(error),
  )
  failingActor.start().send({ type: "START" })
  expect(failures).toEqual([quota, quota])
  expect(failingActor.getSnapshot().status).toBe("active")
  failingActor.stop()
})

test("restored context is frozen like any other context", () => {
  const { machine, clock } = harness()
  const stored = takeCheckpoint(machine, clock)
  const restored = restoreActor(machine, {
    snapshot: JSON.parse(stored) as unknown,
    clock,
    restore: {
      context: decodeUploadContext,
      restartInvocations: () => true,
    },
  })

  expect(Object.isFrozen(restored.getSnapshot().context)).toBe(true)
})

test("a restartSafe service restarts on restore without any restart approval", async () => {
  const calls: string[] = []
  const lookup = Promise.withResolvers<number>()
  const machine = createPriceMachine((sku) => {
    calls.push(sku)

    return lookup.promise
  })
  const stored = JSON.stringify(
    createActor(machine).start().getPersistedSnapshot(),
  )
  const restored = restoreActor(machine, {
    snapshot: JSON.parse(stored) as unknown,
    restore: {
      context: (value) => value as { sku: string; cents: number | null },
    },
  }).start()

  expect(calls).toEqual(["tea", "tea"])
  lookup.resolve(250)
  await lookup.promise
  await Promise.resolve()
  await Promise.resolve()
  expect(restored.getSnapshot().value).toBe("ready")
  expect(restored.getSnapshot().context.cents).toBe(250)
})
