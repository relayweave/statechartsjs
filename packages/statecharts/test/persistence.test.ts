import { expect, it } from "vitest"
import {
  assign,
  createActor,
  createMachine,
  fromCallback,
  fromPromise,
  setup,
  restoreActor,
} from "../src/index.js"
import type {
  Clock,
  EventObject,
  PersistedSnapshot,
  ResumeInvocation,
} from "../src/index.js"

import type { UnhandledActorError } from "../src/index.js"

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

class Clockwork implements Clock {
  time = 0
  next = 0
  readonly jobs = new Map<number, { at: number; run: () => void }>()
  now(): number {
    return this.time
  }
  setTimeout(run: () => void, delay: number): unknown {
    const id = ++this.next

    this.jobs.set(id, { at: this.time + delay, run })

    return id
  }
  clearTimeout(id: unknown): void {
    if (typeof id === "number") this.jobs.delete(id)
  }
  advance(milliseconds: number): void {
    const end = this.time + milliseconds

    for (;;) {
      const dueTimers = [...this.jobs].filter(([, job]) => job.at <= end)

      dueTimers.sort(
        (left, right) => left[1].at - right[1].at || left[0] - right[0],
      )
      const due = dueTimers[0]

      if (!due) break
      this.time = due[1].at
      this.jobs.delete(due[0])
      due[1].run()
    }

    this.time = end
  }
}
function decodeCount(value: unknown): { count: number } {
  if (
    typeof value !== "object" ||
    value === null ||
    !("count" in value) ||
    typeof value.count !== "number"
  )
    throw new TypeError("count context required")

  return { count: value.count }
}

function decodeEmpty(value: unknown): Record<string, never> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).length
  )
    throw new TypeError("empty context required")

  return {}
}

function decodeOperation(value: unknown): { operationId: string } {
  if (
    typeof value !== "object" ||
    value === null ||
    !("operationId" in value) ||
    typeof value.operationId !== "string"
  )
    throw new TypeError("operationId context required")

  return { operationId: value.operationId }
}

const roundTrip = (value: PersistedSnapshot): unknown =>
  JSON.parse(JSON.stringify(value)) as unknown

it("resumes context/configuration without input factories, entry assignments or committed actions replay", () => {
  let factories = 0
  let writes = 0
  const model = setup({
    types: {} as {
      context: { count: number }
      events: { type: "NEXT" }
      input: { seed: number }
    },
  }).createMachine({
    id: "resume",
    version: "1",
    initial: "editing",
    context: ({ input }) => {
      factories++

      return { count: input.seed }
    },
    entry: [
      assign(({ context }) => ({ count: context.count + 1 })),
      () => {
        writes++
      },
    ],
    states: { editing: { on: { NEXT: "review" } }, review: {} },
  })
  const first = createActor(model, { input: { seed: 4 } }).start()

  first.send({ type: "NEXT" })
  const persisted = first.getPersistedSnapshot()

  first.stop()
  const restored = restoreActor(model, {
    snapshot: roundTrip(persisted),
    restore: { context: decodeCount },
  })

  expect(restored.getSnapshot().value).toBe("review")
  expect(restored.getSnapshot().context.count).toBe(5)
  expect(factories).toBe(1)
  expect(writes).toBe(1)
  restored.start()
  expect(writes).toBe(1)
  expect(restored.getSnapshot().status).toBe("active")
  restored.stop()
})

it("resumes remaining timer time without charging offline time or recalculating dynamic delays", () => {
  let resolutions = 0
  const clock = new Clockwork()
  const model = createMachine(
    {
      id: "timer",
      version: "1",
      initial: "waiting",
      states: {
        waiting: { after: { timeout: "done" } },
        done: { type: "final" },
      },
    },
    {
      delays: {
        timeout: () => {
          resolutions++

          return 100
        },
      },
    },
  )
  const first = createActor(model, { clock }).start()

  clock.advance(30)
  const persisted = first.getPersistedSnapshot()

  expect(persisted.timers[0]?.remaining).toBe(70)
  first.stop()
  clock.advance(900)
  const restored = restoreActor(model, {
    snapshot: roundTrip(persisted),
    restore: { context: decodeEmpty },
    clock,
  })

  expect(clock.jobs.size).toBe(0)
  restored.start()
  clock.advance(69)
  expect(restored.getSnapshot().value).toBe("waiting")
  clock.advance(1)
  expect(restored.getSnapshot().status).toBe("done")
  expect(resolutions).toBe(1)
})

it("does not rearm already-fired targetless timers", () => {
  const clock = new Clockwork()
  const model = createMachine<{ count: number }>({
    version: "1",
    context: { count: 0 },
    after: {
      10: { actions: assign(({ context }) => ({ count: context.count + 1 })) },
    },
  })
  const first = createActor(model, { clock }).start()

  clock.advance(10)
  const persisted = first.getPersistedSnapshot()

  expect(persisted.timers).toEqual([])
  first.stop()
  const restored = restoreActor(model, {
    snapshot: persisted,
    restore: { context: decodeCount },
    clock,
  }).start()

  clock.advance(100)
  expect(restored.getSnapshot().context.count).toBe(1)
  restored.stop()
})

it("requires explicit pending-work approval, preserves invocation input and ignores late old results", async () => {
  const old = Promise.withResolvers<string>()
  const fresh = Promise.withResolvers<string>()
  const signals: AbortSignal[] = []
  const inputs: string[] = []
  let calls = 0
  const model = setup({
    types: {} as {
      context: { operationId: string }
      events: { type: "UNUSED" }
    },
    actors: {
      write: fromPromise<string, string>(({ input, signal }) => {
        signals.push(signal)
        inputs.push(input)

        return calls++ === 0 ? old.promise : fresh.promise
      }),
    },
  }).createMachine({
    id: "command",
    version: "1",
    context: { operationId: "op-7" },
    initial: "saving",
    states: {
      saving: {
        invoke: {
          id: "write",
          src: "write",
          input: ({ context }) => context.operationId,
          onDone: "done",
        },
      },
      done: { type: "final" },
    },
  })
  const first = createActor(model).start()
  const persisted = first.getPersistedSnapshot()

  expect(() =>
    restoreActor(model, {
      snapshot: persisted,
      restore: { context: decodeOperation },
    }),
  ).toThrow(/explicit restart approval/)
  expect(calls).toBe(1)
  first.stop()
  const approved: ResumeInvocation[] = []
  const restored = restoreActor(model, {
    snapshot: persisted,
    restore: {
      context: decodeOperation,
      restartInvocations: (invocation) => {
        approved.push(invocation)

        return invocation.id === "write"
      },
    },
  }).start()

  expect(approved).toEqual([
    {
      path: ["write"],
      id: "write",
      src: "write",
      logicType: "promise",
      input: "op-7",
    },
  ])
  expect(inputs).toEqual(["op-7", "op-7"])
  expect(signals[0]?.aborted).toBe(true)
  old.resolve("obsolete")
  await old.promise
  expect(restored.getSnapshot().value).toBe("saving")
  const completed = Promise.withResolvers<void>()

  restored.subscribe({ complete: completed.resolve })
  fresh.resolve("committed")
  await completed.promise
  expect(restored.getSnapshot().value).toBe("done")
  expect(signals[1]?.aborted).toBe(true)
})

it("restarts logic declared restartSafe without consulting the restart policy", () => {
  const starts: string[] = []
  const model = setup({
    types: {} as { context: { count: number }; events: EventObject },
    actors: {
      read: fromPromise<string, string>(
        ({ input }) => {
          starts.push(`read:${input}`)

          return new Promise<string>(() => {})
        },
        { restartSafe: true },
      ),
      watch: fromCallback<EventObject, void>(
        () => {
          starts.push("watch")
        },
        { restartSafe: true },
      ),
    },
  }).createMachine({
    id: "readers",
    version: "1",
    context: { count: 0 },
    type: "parallel",
    states: {
      a: { invoke: { id: "read", src: "read", input: () => "q" } },
      b: { invoke: { id: "watch", src: "watch" } },
    },
  })
  const persisted = createActor(model).start().getPersistedSnapshot()
  const policy: string[] = []

  starts.length = 0
  const restored = restoreActor(model, {
    snapshot: persisted,
    restore: {
      context: decodeCount,
      restartInvocations: (invocation) => {
        policy.push(invocation.id)

        return false
      },
    },
  }).start()

  expect(starts).toEqual(["read:q", "watch"])
  expect(policy).toEqual([])
  restored.stop()

  const guarded = setup({
    types: {} as { context: { count: number }; events: EventObject },
    actors: { write: fromPromise<string, void>(() => new Promise(() => {})) },
  }).createMachine({
    id: "writer",
    version: "1",
    context: { count: 0 },
    initial: "saving",
    states: { saving: { invoke: { id: "write", src: "write" } } },
  })

  expect(() =>
    restoreActor(guarded, {
      snapshot: createActor(guarded).start().getPersistedSnapshot(),
      restore: { context: decodeCount },
    }),
  ).toThrow(/restore\.restartInvocations.*restartSafe: true/)
})

it("does not restart settled targetless promises on restoration", async () => {
  let requests = 0
  const model = setup({
    types: {} as { context: { count: number }; events: EventObject },
  }).createMachine({
    version: "1",
    context: { count: 0 },
    invoke: {
      id: "load",
      src: fromPromise(() => ++requests),
      onDone: {
        actions: assign(({ context }) => ({ count: context.count + 1 })),
      },
    },
  })
  const first = createActor(model).start()

  await Promise.resolve()
  const persisted = first.getPersistedSnapshot()

  expect(persisted.invocations).toEqual([])
  first.stop()
  const restored = restoreActor(model, {
    snapshot: persisted,
    restore: { context: decodeCount },
  }).start()

  await Promise.resolve()
  expect(requests).toBe(1)
  expect(restored.getSnapshot().context.count).toBe(1)
  restored.stop()
})

it("restores invoked child state and timers recursively without child/parent entry replay", () => {
  const clock = new Clockwork()
  let parentEntries = 0
  let childEntries = 0
  const child = createMachine({
    id: "child",
    version: "1",
    entry: () => {
      childEntries++
    },
    initial: "waiting",
    states: {
      waiting: { after: { 100: "complete" } },
      complete: { type: "final" },
    },
  })
  const parent = createMachine({
    id: "parent",
    version: "1",
    entry: () => {
      parentEntries++
    },
    initial: "running",
    states: {
      running: { invoke: { id: "nested", src: child, onDone: "done" } },
      done: { type: "final" },
    },
  })
  const first = createActor(parent, { clock }).start()

  clock.advance(40)
  const persisted = first.getPersistedSnapshot()

  expect(persisted.invocations[0]?.snapshot?.timers[0]?.remaining).toBe(60)
  first.stop()
  expect(() =>
    restoreActor(parent, {
      snapshot: persisted,
      restore: { context: decodeEmpty },
      clock,
    }),
  ).toThrow(/childContext/)
  const restored = restoreActor(parent, {
    snapshot: persisted,
    restore: { context: decodeEmpty, childContext: decodeEmpty },
    clock,
  }).start()

  clock.advance(59)
  expect(restored.getSnapshot().value).toBe("running")
  clock.advance(1)
  expect(restored.getSnapshot().status).toBe("done")
  expect(parentEntries).toBe(1)
  expect(childEntries).toBe(1)
})

it("uses nested invocation paths for explicit stream restart and disposes each scope once", () => {
  const sends: ((event: { type: "FINISH" }) => void)[] = []
  let disposals = 0
  const stream = fromCallback<{ type: "FINISH" }>(({ sendBack }) => {
    sends.push(sendBack)

    return () => {
      disposals++
    }
  })
  const child = createMachine({
    version: "1",
    initial: "running",
    states: {
      running: {
        invoke: { id: "stream", src: stream },
        on: { FINISH: "done" },
      },
      done: { type: "final" },
    },
  })
  const parent = createMachine({
    version: "1",
    initial: "running",
    states: {
      running: { invoke: { id: "child", src: child, onDone: "done" } },
      done: { type: "final" },
    },
  })
  const first = createActor(parent).start()
  const persisted = first.getPersistedSnapshot()

  first.stop()
  expect(disposals).toBe(1)
  const observed: string[][] = []
  const restored = restoreActor(parent, {
    snapshot: persisted,
    restore: {
      context: decodeEmpty,
      childContext: decodeEmpty,
      restartInvocations: (invocation) => {
        observed.push([...invocation.path])

        return true
      },
    },
  }).start()

  expect(observed).toEqual([["child", "stream"]])
  sends[0]?.({ type: "FINISH" })
  expect(restored.getSnapshot().value).toBe("running")
  sends[1]?.({ type: "FINISH" })
  expect(restored.getSnapshot().status).toBe("done")
  restored.stop()
  expect(disposals).toBe(2)
})

it("retains deep history across parallel regions through an execution checkpoint", () => {
  const model = createMachine({
    version: "1",
    initial: "work",
    states: {
      work: {
        initial: "running",
        states: {
          running: {
            type: "parallel",
            states: {
              left: {
                initial: "one",
                states: { one: { on: { NEXT: "two" } }, two: {} },
              },
              right: {
                initial: "one",
                states: { one: { on: { NEXT: "two" } }, two: {} },
              },
            },
          },
          memory: { type: "history", history: "deep" },
        },
      },
      paused: {},
    },
    on: { PAUSE: ".paused", RESUME: ".work.memory" },
  })
  const first = createActor(model).start()

  first.send({ type: "NEXT" })
  first.send({ type: "PAUSE" })
  const persisted = first.getPersistedSnapshot()

  first.stop()
  const restored = restoreActor(model, {
    snapshot: roundTrip(persisted),
    restore: { context: decodeEmpty },
  }).start()

  restored.send({ type: "RESUME" })
  expect(restored.getSnapshot().value).toEqual({
    work: { running: { left: "two", right: "two" } },
  })
  restored.stop()
})

it("does not replay compound completion notifications from a restored stable configuration", () => {
  const model = createMachine<{ count: number }>({
    version: "1",
    context: { count: 0 },
    initial: "work",
    states: {
      work: {
        initial: "done",
        onDone: {
          actions: assign(({ context }) => ({ count: context.count + 1 })),
        },
        states: { done: { type: "final" } },
      },
    },
  })
  const first = createActor(model).start()
  const persisted = first.getPersistedSnapshot()

  first.stop()
  const restored = restoreActor(model, {
    snapshot: persisted,
    restore: { context: decodeCount },
  }).start()

  restored.send({ type: "UNRELATED" })
  expect(restored.getSnapshot().context.count).toBe(1)
  restored.stop()
})

it("rejects incompatible, malformed and app-invalid checkpoints before running effects", () => {
  let entries = 0
  const model = createMachine({
    id: "validated",
    version: "1",
    context: { count: 1 },
    entry: () => {
      entries++
    },
    initial: "a",
    states: { a: { on: { NEXT: "b" } }, b: {} },
  })
  const first = createActor(model).start()
  const persisted = first.getPersistedSnapshot()

  first.stop()
  const restore = { context: decodeCount }
  const cases = [
    { snapshot: { ...persisted, version: 99 }, error: /snapshot.version/ },
    {
      snapshot: {
        ...persisted,
        machine: { ...persisted.machine, version: "2" },
      },
      error: /machine.*mismatch/,
    },
    {
      snapshot: {
        ...persisted,
        state: { ...persisted.state, active: ["validated.a"] },
      },
      error: /active/,
    },
    {
      snapshot: {
        ...persisted,
        state: {
          ...persisted.state,
          active: ["validated", "validated.a", "validated.b"],
        },
      },
      error: /exactly one/,
    },
    {
      snapshot: {
        ...persisted,
        state: { ...persisted.state, completed: ["validated.a"] },
      },
      error: /completed/,
    },
    {
      snapshot: {
        ...persisted,
        state: { ...persisted.state, context: { count: "wrong" } },
      },
      error: /count context/,
    },
    {
      snapshot: {
        ...persisted,
        state: { ...persisted.state, history: { missing: ["validated.a"] } },
      },
      error: /history/,
    },
    {
      snapshot: {
        ...persisted,
        timers: [{ id: "unknown", ownerId: "validated.a", remaining: 5 }],
      },
      error: /timer/,
    },
    { snapshot: { ...persisted, injected: true }, error: /unsupported field/ },
  ]

  for (const item of cases)
    expect(() =>
      restoreActor(model, { snapshot: item.snapshot, restore }),
    ).toThrow(item.error)
  const changed = createMachine({
    id: "validated",
    version: "1",
    initial: "a",
    states: { a: { on: { NEXT: "a" } }, b: {} },
  })

  expect(() =>
    restoreActor(changed, {
      snapshot: persisted,
      restore: { context: decodeEmpty },
    }),
  ).toThrow(/definition mismatch/)
  expect(entries).toBe(1)
})

it("rejects lossy context serialization without executing getters", () => {
  let reads = 0
  const context = Object.defineProperty({}, "unsafe", {
    enumerable: true,
    get: () => {
      reads++

      return 1
    },
  })
  const first = createActor(
    createMachine({ version: "1", context: () => context }),
  ).start()

  expect(() => first.getPersistedSnapshot()).toThrow(/accessors/)
  expect(reads).toBe(0)
  first.stop()
  const second = createActor(
    createMachine({ version: "1", context: () => ({ date: new Date(0) }) }),
  ).start()

  expect(() => second.getPersistedSnapshot()).toThrow(/class instances/)
  second.stop()
})

it("rejects unsafe checkpoint timing, simulations, missing model versions and unobservable timer clocks", () => {
  const model = createMachine({ version: "1" })
  const unstarted = createActor(model)

  expect(() => unstarted.getPersistedSnapshot()).toThrow(/started, quiescent/)
  unstarted.stop()
  const simulation = createActor(model, { effects: false }).start()

  expect(() => simulation.getPersistedSnapshot()).toThrow(/simulation/)
  simulation.stop()
  const unversioned = createActor(createMachine({})).start()

  expect(() => unversioned.getPersistedSnapshot()).toThrow(/machine.version/)
  unversioned.stop()
  const clock = { setTimeout: () => 1, clearTimeout: () => {} }
  const timed = createActor(
    createMachine({ version: "1", after: { 100: {} } }),
    { clock },
  ).start()

  expect(() => timed.getPersistedSnapshot()).toThrow(/clock.now/)
  timed.stop()
})

it("allows quiescent subscription checkpoints but rejects persistence inside actions", () => {
  let capture: (() => void) | undefined
  const model = createMachine({
    version: "1",
    context: { pings: 0 },
    on: {
      PING: {
        actions: [
          () => capture?.(),
          assign(({ context }: { context: { pings: number } }) => ({
            pings: context.pings + 1,
          })),
        ],
      },
    },
  })
  const actor = createActor(model)
  const checkpoints: PersistedSnapshot[] = []

  actor.subscribe(() => {
    checkpoints.push(actor.getPersistedSnapshot())
  })
  actor.start()
  capture = () => {
    expect(() => actor.getPersistedSnapshot()).toThrow(/quiescent/)
  }

  actor.send({ type: "PING" })
  expect(checkpoints.map((item) => item.state.status)).toEqual([
    "active",
    "active",
  ])
  actor.stop()
})

it("restores terminal output/errors without reviving stopped or failed instances", () => {
  const { reports, reportError } = captureReports()

  let writes = 0
  const doneModel = createMachine({
    version: "1",
    type: "final",
    entry: () => {
      writes++
    },
    output: { receipt: "committed" },
  })
  const done = createActor(doneModel, { reportError }).start()
  const restored = restoreActor(doneModel, {
    reportError,
    snapshot: roundTrip(done.getPersistedSnapshot()),
    restore: { context: decodeEmpty },
  }).start()

  expect(restored.getSnapshot().output).toEqual({ receipt: "committed" })
  expect(writes).toBe(1)
  let completions = 0

  restored.subscribe({
    complete: () => {
      completions++
    },
  })
  restored.start().stop()
  expect(completions).toBe(1)
  const errorModel = createMachine({
    version: "1",
    entry: () => {
      throw new RangeError("failed")
    },
  })
  const failed = createActor(errorModel, { reportError }).start()
  const restoredFailure = restoreActor(errorModel, {
    reportError,
    snapshot: roundTrip(failed.getPersistedSnapshot()),
    restore: { context: decodeEmpty },
  }).start()

  expect(restoredFailure.getSnapshot().status).toBe("error")
  expect(restoredFailure.getSnapshot().error).toMatchObject({
    name: "RangeError",
    message: "failed",
  })
  const activeModel = createMachine({ version: "1" })
  const stopped = createActor(activeModel, { reportError }).start().stop()
  const terminal = restoreActor(activeModel, {
    reportError,
    snapshot: stopped.getPersistedSnapshot(),
    restore: { context: decodeEmpty },
  }).start()

  expect(terminal.getSnapshot().status).toBe("stopped")
  expect(reports).toHaveLength(1)
})

it("routes synchronous invocation input errors and asynchronous callback errors through onError", () => {
  let requests = 0
  const failedInput = createActor(
    createMachine({
      initial: "loading",
      states: {
        loading: {
          invoke: {
            src: fromPromise(() => ++requests),
            input: () => {
              throw new Error("invalid input")
            },
            onError: "failed",
          },
        },
        failed: {},
      },
    }),
  ).start()

  expect(failedInput.getSnapshot().value).toBe("failed")
  expect(requests).toBe(0)
  failedInput.stop()
  let report: ((error: unknown) => void) | undefined
  let cleanup = 0
  const model = createMachine({
    initial: "live",
    states: {
      live: {
        invoke: {
          src: fromCallback(({ sendError }) => {
            report = sendError

            return () => {
              cleanup++
            }
          }),
          onError: "failed",
        },
      },
      failed: {},
    },
  })
  const actor = createActor(model).start()

  report?.(new Error("stream failed"))
  expect(actor.getSnapshot().value).toBe("failed")
  expect(cleanup).toBe(1)
  report?.(new Error("late"))
  actor.stop()
  expect(cleanup).toBe(1)
})
