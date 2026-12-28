import {
  createActor,
  createMachine,
  fromCallback,
  fromPromise,
  setup,
} from "@relayweave/statecharts"
import { expect, test } from "vitest"
import {
  confirmation,
  createCheckout,
  createEditor,
  createTicker,
  order,
  type Receipt,
  type SaveRequest,
} from "./services-and-effects"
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

/** Lets promise continuations run; no timers involved. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve()
}

/** A request the test resolves by hand, recording what the "server" saw. */
function controlledRequest() {
  const calls: {
    input: { body: string }
    signal: AbortSignal
    result: PromiseWithResolvers<Receipt>
  }[] = []
  const committed: string[] = []
  const request: SaveRequest = (input, signal) => {
    const result = Promise.withResolvers<Receipt>()

    calls.push({ input, signal, result })
    committed.push(input.body) // the write happens when the request is sent

    return result.promise
  }

  return { request, calls, committed }
}

test("an action runs once, synchronously, in exit -> transition -> entry order", () => {
  const audit: string[] = []
  const actor = createActor(createCheckout((line) => audit.push(line))).start()

  actor.send({ type: "ADD" })
  actor.send({ type: "ADD" })
  actor.send({ type: "PAY" })

  expect(audit).toEqual(["exit shopping", "pay 2", "enter paid"])
  expect(actor.getSnapshot().status).toBe("done")
})

test("an action that returns a promise fails the actor: nothing owns the work", async () => {
  const unowned = createMachine({
    on: { GO: { actions: () => Promise.resolve() as unknown as void } },
  })
  const actor = createActor(unowned).start()
  const errors: unknown[] = []

  actor.subscribe({ error: (error) => errors.push(error) })
  actor.send({ type: "GO" })
  await settle()

  expect(actor.getSnapshot().status).toBe("error")
  expect(String(errors[0])).toMatch(/put asynchronous work in an invoked/)
})

test("a promise service receives its input and an unaborted signal, then completes through onDone", async () => {
  const { request, calls } = controlledRequest()
  const actor = createActor(createEditor(request)).start()

  expect(calls).toHaveLength(0) // nothing runs before the state is entered
  actor.send({ type: "SAVE" })
  expect(calls).toHaveLength(1)
  expect(calls[0]?.input).toEqual({ body: "Hello" })
  expect(calls[0]?.signal.aborted).toBe(false)

  calls[0]?.result.resolve({ receipt: "r-1" })
  await settle()

  expect(actor.getSnapshot().value).toBe("saved")
  expect(actor.getSnapshot().context.receipt).toBe("r-1")
  // The scope is closed once the service settles, so the signal aborts too.
  expect(calls[0]?.signal.aborted).toBe(true)
})

test("a rejection routes through onError; without onError it fails the actor", async () => {
  const { reports, reportError } = captureReports()

  const { request, calls } = controlledRequest()
  const actor = createActor(createEditor(request), { reportError }).start()

  actor.send({ type: "SAVE" })
  calls[0]?.result.reject(new Error("offline"))
  await settle()
  expect(actor.getSnapshot().value).toBe("failed")
  expect(actor.getSnapshot().context.error).toBe("offline")

  const unhandled = createActor(
    createMachine({
      invoke: {
        src: fromPromise<void, void>(() => Promise.reject(new Error("boom"))),
      },
    }),
    { reportError },
  ).start()

  await settle()
  expect(unhandled.getSnapshot().status).toBe("error")
  expect(reports).toHaveLength(1)
})

test("leaving the state aborts the signal and ignores a late result, even if the producer ignores the signal", async () => {
  const { request, calls } = controlledRequest()
  const actor = createActor(createEditor(request)).start()

  actor.send({ type: "SAVE" })
  actor.send({ type: "CANCEL" })
  expect(actor.getSnapshot().value).toBe("editing")
  expect(calls[0]?.signal.aborted).toBe(true)

  // The request never looked at `signal`; it resolves anyway.
  calls[0]?.result.resolve({ receipt: "late" })
  await settle()

  expect(actor.getSnapshot().value).toBe("editing")
  expect(actor.getSnapshot().context.receipt).toBeNull()
})

test("a late rejection after cancellation is ignored too", async () => {
  const { request, calls } = controlledRequest()
  const actor = createActor(createEditor(request)).start()

  actor.send({ type: "SAVE" })
  actor.send({ type: "CANCEL" })
  calls[0]?.result.reject(new Error("too late"))
  await settle()

  expect(actor.getSnapshot().status).toBe("active")
  expect(actor.getSnapshot().value).toBe("editing")
  expect(actor.getSnapshot().context.error).toBeNull()
})

test("cancellation stops listening; it does not undo what the request already did", () => {
  const { request, committed } = controlledRequest()
  const actor = createActor(createEditor(request)).start()

  actor.send({ type: "SAVE" })
  actor.send({ type: "CANCEL" })

  expect(actor.getSnapshot().value).toBe("editing")
  expect(committed).toEqual(["Hello"]) // still "written"
})

test("reentering the state starts a new invocation and only the new result counts", async () => {
  const { request, calls } = controlledRequest()
  const actor = createActor(createEditor(request)).start()

  actor.send({ type: "SAVE" })
  actor.send({ type: "RESTART" })
  expect(calls).toHaveLength(2)
  expect(calls.map((call) => call.signal.aborted)).toEqual([true, false])

  calls[0]?.result.resolve({ receipt: "old" })
  await settle()
  expect(actor.getSnapshot().value).toBe("saving")

  calls[1]?.result.resolve({ receipt: "new" })
  await settle()
  expect(actor.getSnapshot().context.receipt).toBe("new")
})

test("stopping the actor aborts the in-flight request", async () => {
  const { request, calls } = controlledRequest()
  const actor = createActor(createEditor(request)).start()

  actor.send({ type: "SAVE" })
  actor.stop()
  expect(calls[0]?.signal.aborted).toBe(true)
  calls[0]?.result.resolve({ receipt: "late" })
  await settle()
  expect(actor.getSnapshot().status).toBe("stopped")
  expect(actor.getSnapshot().context.receipt).toBeNull()
})

function feedSource() {
  const state = {
    subscriptions: 0,
    disposals: 0,
    push: (_value: number) => {},
    fail: (_error: unknown) => {},
  }
  const subscribe = (
    onValue: (value: number) => void,
    onFailure: (error: unknown) => void,
  ) => {
    state.subscriptions++
    // Deliberately keep the callbacks after disposal to model a producer
    // that fires one more time after it was told to stop.
    state.push = onValue
    state.fail = onFailure

    return () => {
      state.disposals++
    }
  }

  return { state, subscribe }
}

test("a callback service sends many events and never completes by itself", () => {
  const { state, subscribe } = feedSource()
  const actor = createActor(createTicker(subscribe)).start()

  state.push(1)
  state.push(2)
  state.push(3)

  expect(actor.getSnapshot().context.latest).toBe(3)
  expect(actor.getSnapshot().value).toBe("live")
  expect(actor.getSnapshot().status).toBe("active")
  expect(state.subscriptions).toBe(1)
  actor.stop()
})

test("leaving the state runs the disposer once and silences the producer; entering again resubscribes", () => {
  const { state, subscribe } = feedSource()
  const actor = createActor(createTicker(subscribe)).start()

  actor.send({ type: "PAUSE" })
  expect(state.disposals).toBe(1)
  state.push(99) // late emission after disposal
  expect(actor.getSnapshot().context.latest).toBeNull()

  actor.send({ type: "RESUME" })
  expect(state.subscriptions).toBe(2)
  state.push(5)
  expect(actor.getSnapshot().context.latest).toBe(5)

  actor.stop()
  actor.stop()
  expect(state.disposals).toBe(2) // once per subscription, never twice
})

test("sendError routes through onError and cleans up once; later errors are ignored", () => {
  const { state, subscribe } = feedSource()
  const actor = createActor(createTicker(subscribe)).start()

  state.fail(new Error("socket closed"))
  expect(actor.getSnapshot().value).toBe("failed")
  expect(state.disposals).toBe(1)
  state.fail(new Error("again"))
  actor.stop()
  expect(state.disposals).toBe(1)
})

test("a child machine receives input, runs under the parent's clock and reports output", () => {
  const clock = new ManualClock()
  const actor = createActor(order, { clock }).start()

  actor.send({ type: "CONFIRM" })
  expect(clock.pending).toBe(1) // the child's timer
  clock.advance(49)
  expect(actor.getSnapshot().value).toBe("confirming")
  clock.advance(1)
  expect(actor.getSnapshot().value).toBe("confirmed")
  expect(actor.getSnapshot().context.waitedMs).toBe(50)
  expect(confirmation.id).toBe("confirmation")
})

test("leaving the state stops the child and its timers", () => {
  const clock = new ManualClock()
  const actor = createActor(order, { clock }).start()

  actor.send({ type: "CONFIRM" })
  actor.send({ type: "CANCEL" })
  expect(clock.pending).toBe(0)
  clock.advance(1000)
  expect(actor.getSnapshot().value).toBe("reviewing")
  expect(actor.getSnapshot().context.waitedMs).toBeNull()
})

test("a service declared on a parent state outlives its child states", () => {
  let starts = 0
  let disposals = 0
  const machine = setup({
    types: {} as { events: { type: "NEXT" } | { type: "END" } },
    actors: {
      watch: fromCallback<{ type: "NEXT" }, void>(() => {
        starts++

        return () => {
          disposals++
        }
      }),
    },
  }).createMachine({
    initial: "session",
    states: {
      session: {
        invoke: { src: "watch" },
        initial: "a",
        on: { END: "ended" },
        states: { a: { on: { NEXT: "b" } }, b: {} },
      },
      ended: {},
    },
  })
  const actor = createActor(machine).start()

  actor.send({ type: "NEXT" })
  expect(actor.getSnapshot().matches({ session: "b" })).toBe(true)
  expect([starts, disposals]).toEqual([1, 0])
  actor.send({ type: "END" })
  expect([starts, disposals]).toEqual([1, 1])
})

test("a parent's events do not reach an invoked child: data moves through input and output", () => {
  let received = 0
  const child = setup({
    types: {} as { events: { type: "PING" } },
  }).createMachine({
    on: { PING: { actions: () => void received++ } },
  })
  const parent = setup({
    types: {} as { events: { type: "PING" } },
    actors: { child },
  }).createMachine({
    invoke: { src: "child" },
    on: { PING: {} },
  })
  const actor = createActor(parent).start()

  actor.send({ type: "PING" })
  expect(received).toBe(0)
  actor.stop()
})

function watched(reportError: (error: UnhandledActorError) => void) {
  const log = { starts: 0, disposals: 0 }
  const machine = setup({
    types: {} as { events: { type: "END" } | { type: "BREAK" } },
    actors: {
      watch: fromCallback<{ type: "END" }, void>(() => {
        log.starts++

        return () => {
          log.disposals++
        }
      }),
    },
  }).createMachine({
    initial: "watching",
    states: {
      watching: {
        invoke: { src: "watch" },
        on: {
          END: "ended",
          BREAK: {
            actions: () => {
              throw new Error("action failed")
            },
          },
        },
      },
      ended: { type: "final" },
    },
  })

  return { log, actor: createActor(machine, { reportError }).start() }
}

test("reaching a final state, an error or stop() each clean the service up exactly once", () => {
  const { reports, reportError } = captureReports()

  const completed = watched(reportError)

  completed.actor.send({ type: "END" })
  expect(completed.actor.getSnapshot().status).toBe("done")
  expect(completed.log).toEqual({ starts: 1, disposals: 1 })
  completed.actor.stop()
  expect(completed.log.disposals).toBe(1)

  const broken = watched(reportError)

  broken.actor.send({ type: "BREAK" })
  expect(broken.actor.getSnapshot().status).toBe("error")
  expect(broken.log).toEqual({ starts: 1, disposals: 1 })

  const stopped = watched(reportError)

  stopped.actor.stop()
  expect(stopped.log).toEqual({ starts: 1, disposals: 1 })
  expect(reports).toHaveLength(1)
})

test("an unhandled service rejection ends the actor, which then ignores events", async () => {
  const { reports, reportError } = captureReports()

  const actor = createActor(
    createMachine({
      on: { PING: {} },
      invoke: {
        src: fromPromise<void, void>(() => Promise.reject(new Error("boom"))),
      },
    }),
    { reportError },
  ).start()

  await settle()
  expect(actor.getSnapshot().status).toBe("error")
  expect(() => actor.send({ type: "PING" })).not.toThrow()
  expect(actor.getSnapshot().status).toBe("error")
  expect(reports).toHaveLength(1)
})

test("a disposer must return synchronously; a promise from it fails the actor", () => {
  const { reports, reportError } = captureReports()

  const actor = createActor(
    setup({
      types: {} as { events: { type: "LEAVE" } },
      actors: {
        stream: fromCallback<never, void>(
          () => (async () => {}) as unknown as () => void,
        ),
      },
    }).createMachine({
      initial: "live",
      states: {
        live: { invoke: { src: "stream" }, on: { LEAVE: "gone" } },
        gone: {},
      },
    }),
    { reportError },
  ).start()

  actor.send({ type: "LEAVE" })
  expect(actor.getSnapshot().status).toBe("error")
  expect(reports).toHaveLength(1)
})
