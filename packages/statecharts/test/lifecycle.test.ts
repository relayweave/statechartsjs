import { expect, it } from "vitest"
import {
  assign,
  createActor,
  createMachine,
  fromCallback,
  fromPromise,
  raise,
  setup,
  type Clock,
  type InspectionEvent,
} from "../src/index.js"

class ManualClock implements Clock {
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
  advance(ms: number): void {
    const end = this.time + ms

    for (;;) {
      const dueTimers = [...this.jobs.entries()].filter(
        ([, job]) => job.at <= end,
      )

      dueTimers.sort((a, b) => a[1].at - b[1].at || a[0] - b[0])
      const due = dueTimers[0]

      if (!due) break
      this.time = due[1].at
      this.jobs.delete(due[0])
      due[1].run()
    }

    this.time = end
  }
}

it("queues sends from initial subscribers until every subscriber observes the initial macrostep", () => {
  const actor = createActor(
    createMachine({ initial: "a", states: { a: { on: { GO: "b" } }, b: {} } }),
  )
  const seen: string[] = []

  actor.subscribe((snapshot) => {
    seen.push(`first:${String(snapshot.value)}`)

    if (snapshot.matches("a")) actor.send({ type: "GO" })
  })
  actor.subscribe((snapshot) => {
    seen.push(`second:${String(snapshot.value)}`)
  })
  actor.start()
  expect(seen).toEqual(["first:a", "second:a", "first:b", "second:b"])
  actor.stop()
})

it("drops queued callback events from a generation exited earlier in the same mailbox drain", () => {
  let starts = 0
  let disposals = 0
  const signals: AbortSignal[] = []
  const source = fromCallback<
    { type: "REENTER" } | { type: "OLD" } | { type: "NEW" },
    void
  >(({ sendBack, signal }) => {
    signals.push(signal)

    if (++starts === 1) {
      sendBack({ type: "REENTER" })
      sendBack({ type: "OLD" })
    } else sendBack({ type: "NEW" })

    return () => {
      disposals++
    }
  })
  const actor = createActor(
    setup({
      types: {} as {
        context: { count: number }
        events: { type: "REENTER" } | { type: "OLD" } | { type: "NEW" }
      },
    }).createMachine({
      context: { count: 0 },
      initial: "watching",
      states: {
        watching: {
          invoke: { src: source },
          on: {
            REENTER: { target: "watching", reenter: true },
            OLD: {
              actions: assign(({ context }) => ({
                count: context.count + 100,
              })),
            },
            NEW: {
              actions: assign(({ context }) => ({ count: context.count + 1 })),
            },
          },
        },
      },
    }),
  ).start()

  expect(actor.getSnapshot().context.count).toBe(1)
  expect(starts).toBe(2)
  expect(disposals).toBe(1)
  expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
  actor.stop()
  expect(disposals).toBe(2)
})

it("ignores old promise results after reentry and exposes only the new generation's output", async () => {
  const requests = [
    Promise.withResolvers<string>(),
    Promise.withResolvers<string>(),
  ]
  let starts = 0
  const machine = setup({
    types: {} as {
      context: { receipt: string }
      events: { type: "REENTER" }
      output: string
    },
    actors: {
      load: fromPromise<string, void>(() => requests[starts++]!.promise),
    },
  }).createMachine({
    context: { receipt: "" },
    initial: "loading",
    output: ({ context }) => context.receipt,
    states: {
      loading: {
        invoke: {
          src: "load",
          onDone: {
            target: "done",
            actions: assign(({ event }) => ({ receipt: event.output })),
          },
        },
        on: { REENTER: { target: "loading", reenter: true } },
      },
      done: { type: "final" },
    },
  })
  const actor = createActor(machine).start()
  const completed = Promise.withResolvers<void>()

  actor.subscribe({ complete: completed.resolve, error: completed.reject })
  actor.send({ type: "REENTER" })
  requests[0]!.resolve("old")
  await requests[0]!.promise
  await Promise.resolve()
  expect(actor.getSnapshot().matches("loading")).toBe(true)
  requests[1]!.resolve("new")
  await completed.promise
  expect(actor.getSnapshot().output).toBe("new")
})

it("composes a synchronously final child machine and disposes its invocation even for targetless onDone", () => {
  let childEntries = 0
  const child = setup({
    types: {} as { context: {}; output: string },
  }).createMachine({
    context: {},
    initial: "done",
    output: "child receipt",
    entry: () => {
      childEntries++
    },
    states: { done: { type: "final" } },
  })
  const parent = setup({
    types: {} as { context: { receipt: string } },
    actors: { child },
  }).createMachine({
    context: { receipt: "" },
    initial: "active",
    states: {
      active: {
        invoke: {
          id: "child",
          src: "child",
          onDone: {
            actions: assign(({ event }) => ({ receipt: event.output })),
          },
        },
      },
    },
  })
  const traces: InspectionEvent[] = []
  const actor = createActor(parent, {
    inspect: (event) => traces.push(event),
  }).start()

  expect(actor.getSnapshot().context.receipt).toBe("child receipt")
  expect(actor.getSnapshot().status).toBe("active")
  expect(childEntries).toBe(1)
  expect(
    traces.filter(
      (event) =>
        event.type === "service-stop" && event.invocationId === "child",
    ),
  ).toHaveLength(1)
  actor.stop()
  expect(
    traces.filter(
      (event) =>
        event.type === "service-stop" && event.invocationId === "child",
    ),
  ).toHaveLength(1)
})

it("retains a parent's stream and dynamic timer across sibling transitions and targetless edits", () => {
  const clock = new ManualClock()
  let starts = 0
  let disposals = 0
  const machine = setup({
    types: {} as {
      context: { ms: number; edits: number }
      events: { type: "NEXT" } | { type: "EDIT" }
    },
    actors: {
      stream: fromCallback<never, void>(() => {
        starts++

        return () => {
          disposals++
        }
      }),
    },
    delays: { WAIT: ({ context }) => context.ms },
  }).createMachine({
    id: "session",
    context: { ms: 20, edits: 0 },
    initial: "parent",
    states: {
      parent: {
        initial: "a",
        invoke: { src: "stream" },
        after: { WAIT: "expired" },
        on: {
          EDIT: {
            actions: assign(({ context }) => ({ edits: context.edits + 1 })),
          },
        },
        states: { a: { on: { NEXT: "b" } }, b: {} },
      },
      expired: { type: "final" },
    },
  })
  const actor = createActor(machine, { clock }).start()

  clock.advance(10)
  actor.send({ type: "NEXT" })
  actor.send({ type: "EDIT" })
  expect(actor.getSnapshot().matches("parent.b")).toBe(true)
  expect(starts).toBe(1)
  expect(disposals).toBe(0)
  expect(clock.jobs.size).toBe(1)
  clock.advance(10)
  expect(actor.getSnapshot().value).toBe("expired")
  expect(disposals).toBe(1)
  expect(clock.jobs.size).toBe(0)
})

it("restarts a state-owned timer at the reentry time, not the original deadline", () => {
  const clock = new ManualClock()
  const actor = createActor(
    createMachine({
      initial: "waiting",
      states: {
        waiting: {
          after: { 20: "done" },
          on: { REENTER: { target: "waiting", reenter: true } },
        },
        done: { type: "final" },
      },
    }),
    { clock },
  ).start()

  clock.advance(10)
  actor.send({ type: "REENTER" })
  clock.advance(10)
  expect(actor.getSnapshot().matches("waiting")).toBe(true)
  clock.advance(10)
  expect(actor.getSnapshot().status).toBe("done")
  expect(clock.jobs.size).toBe(0)
})

it("cleans every scope once on an action error, including when another disposer throws", () => {
  const cleaned: string[] = []
  const failure = new Error("action failure")
  const cleanupFailure = new Error("cleanup failure")
  const hostTasks: (() => void)[] = []
  const originalQueueMicrotask = globalThis.queueMicrotask
  const actor = createActor(
    createMachine({
      invoke: [
        {
          src: fromCallback<never, void>(() => () => {
            cleaned.push("first")

            throw cleanupFailure
          }),
        },
        {
          src: fromCallback<never, void>(() => () => {
            cleaned.push("second")
          }),
        },
      ],
      on: {
        CRASH: {
          actions: () => {
            throw failure
          },
        },
      },
    }),
  )
  const errors: unknown[] = []
  let completions = 0

  actor.subscribe({
    error: (error) => errors.push(error),
    complete: () => {
      completions++
    },
  })
  globalThis.queueMicrotask = (hostTask) => {
    hostTasks.push(hostTask)
  }

  try {
    actor.start()
    actor.send({ type: "CRASH" })
    expect(actor.getSnapshot().status).toBe("error")
    expect(actor.getSnapshot().error).toBe(failure)
    expect(cleaned).toEqual(["first", "second"])
    expect(errors).toEqual([failure])
    expect(completions).toBe(0)
    actor.stop().start()
    actor.send({ type: "CRASH" })
    expect(cleaned).toEqual(["first", "second"])
    expect(hostTasks).toHaveLength(1)
    let observed: unknown

    try {
      hostTasks[0]!()
    } catch (error) {
      observed = error
    }

    expect(observed).toBe(cleanupFailure)
  } finally {
    globalThis.queueMicrotask = originalQueueMicrotask
    actor.stop()
  }
})

it("settles assignments and raised events in effect-disabled simulation without starting work", () => {
  const clock = new ManualClock()
  const effects: string[] = []
  const machine = setup({
    types: {} as { context: { count: number }; events: { type: "ADVANCE" } },
  }).createMachine({
    context: { count: 0 },
    initial: "a",
    entry: [
      assign(() => ({ count: 1 })),
      () => {
        effects.push("entry")
      },
      raise({ type: "ADVANCE" }),
    ],
    states: {
      a: { on: { ADVANCE: "b" } },
      b: {
        entry: assign(({ context }) => ({ count: context.count + 1 })),
        invoke: {
          src: fromPromise<string, void>(async () => {
            effects.push("service")

            return "done"
          }),
        },
        after: { 10: "c" },
      },
      c: {},
    },
  })
  const actor = createActor(machine, { clock, effects: false }).start()

  expect(actor.getSnapshot().value).toBe("b")
  expect(actor.getSnapshot().context.count).toBe(2)
  expect(clock.jobs.size).toBe(0)
  expect(effects).toEqual([])
  actor.stop()
})

it("keeps repeated subscription updates separate from finite completion", () => {
  type DataEvent = { type: "DATA"; value: number }
  let publish!: (event: DataEvent) => void
  let disposed = 0
  const machine = setup({
    types: {} as { context: { value: number }; events: DataEvent },
    actors: {
      stream: fromCallback<DataEvent, void>(({ sendBack }) => {
        publish = sendBack

        return () => {
          disposed++
        }
      }),
    },
  }).createMachine({
    context: { value: 0 },
    initial: "watching",
    states: {
      watching: {
        invoke: { src: "stream", onDone: "done" },
        on: {
          DATA: { actions: assign(({ event }) => ({ value: event.value })) },
        },
      },
      done: { type: "final" },
    },
  })
  const actor = createActor(machine).start()

  publish({ type: "DATA", value: 1 })
  publish({ type: "DATA", value: 2 })
  expect(actor.getSnapshot().context.value).toBe(2)
  expect(actor.getSnapshot().matches("watching")).toBe(true)
  expect(disposed).toBe(0)
  actor.stop()
  expect(disposed).toBe(1)
})

it("stopping before start never commits the preplanned entry effects or restarts a stopped actor", () => {
  let entries = 0
  const actor = createActor(
    createMachine({
      entry: () => {
        entries++
      },
    }),
  )
  let completed = 0

  actor.stop().start()
  actor.subscribe({
    complete: () => {
      completed++
    },
  })
  expect(actor.getSnapshot().status).toBe("stopped")
  expect(entries).toBe(0)
  expect(completed).toBe(1)
})
