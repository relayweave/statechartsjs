import {
  assign,
  createActor,
  emit,
  createMachine,
  event,
  fromCallback,
  initialTransition,
  raise,
  setup,
  transition,
  type EventObject,
  type UnhandledActorError,
} from "@relayweave/statecharts"
import { afterEach, expect, test, vi } from "vitest"
import {
  cart,
  createFlow,
  createSaver,
  handleFailure,
  reportFailure,
  planBeforeEffects,
  reentrantSend,
  toggleMachine,
} from "./execution-model"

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

test("a step runs exit actions deepest first, transition actions, then entry actions ancestors first", () => {
  const log: string[] = []
  const actor = createActor(createFlow(log)).start()

  expect(log).toEqual([
    "enter editing (relayweave.init)",
    "enter draft (relayweave.init)",
  ])

  log.length = 0
  actor.send({ type: "SUBMIT" })
  expect(log.slice(0, 7)).toEqual([
    "exit draft (SUBMIT)",
    "exit editing (SUBMIT)",
    "action 1 (SUBMIT)",
    "action 2 (SUBMIT)",
    "enter sending (SUBMIT)",
    "enter routing (SUBMIT)",
    // `always` is taken before the raised event is handled
    "exit routing (SUBMIT)",
  ])
})

test("eventless transitions settle first, then raised events; the full trace", () => {
  const log: string[] = []
  const actor = createActor(createFlow(log)).start()

  log.length = 0
  actor.send({ type: "SUBMIT" })
  expect(log).toEqual([
    "exit draft (SUBMIT)",
    "exit editing (SUBMIT)",
    "action 1 (SUBMIT)",
    "action 2 (SUBMIT)",
    "enter sending (SUBMIT)",
    "enter routing (SUBMIT)",
    "exit routing (SUBMIT)",
    "always (SUBMIT)",
    "enter waiting (SUBMIT)",
    "handle AUDIT (AUDIT)",
  ])
  expect(actor.getSnapshot().value).toEqual({ sending: "waiting" })
  expect(actor.getSnapshot().context.submitted).toBe(1)
})

test("one settled snapshot is published per event that changes something, and none otherwise", () => {
  const log: string[] = []
  const actor = createActor(createFlow(log))
  const values: unknown[] = []

  actor.subscribe((snapshot) => values.push(snapshot.value))
  actor.start()
  actor.send({ type: "SUBMIT" })

  const settled = actor.getSnapshot()

  actor.send({ type: "PING" })
  expect(actor.getSnapshot()).toBe(settled) // PING changed nothing
  expect(values).toEqual([
    { editing: "draft" },
    { sending: "waiting" }, // routing and the raised AUDIT left no trace
  ])
})

test("entry actions of the initial states receive the init event with the input", () => {
  let received: unknown

  createActor(
    createMachine<Record<string, never>, EventObject, { seed: number }>({
      context: () => ({}),
      entry: ({ event: init }) => {
        received = init
      },
    }),
    { input: { seed: 3 } },
  ).start()
  expect(received).toEqual({ type: "relayweave.init", input: { seed: 3 } })
})

test("imperative actions see the context as of their position; guards run before any of them", () => {
  expect(planBeforeEffects()).toEqual([
    "guard NEXT: 1",
    "action before assign: 0",
    "action after assign: 1",
  ])
})

test("inside an action, getSnapshot still returns the previous settled snapshot", () => {
  const seen: number[] = []
  const actor = createActor(
    createMachine({
      context: { n: 0 },
      on: {
        GO: {
          actions: [
            assign({ n: 1 }),
            () => seen.push(actor.getSnapshot().context.n),
          ],
        },
      },
    }),
  ).start()

  actor.send({ type: "GO" })
  expect(seen).toEqual([0])
  expect(actor.getSnapshot().context.n).toBe(1)
})

test("an event sent while another is processed waits in the mailbox", () => {
  expect(reentrantSend()).toEqual({
    first: ["a", "b", "a"],
    second: ["a", "b", "a"],
  })

  const order: string[] = []
  const actor = createActor(
    createMachine({
      initial: "a",
      states: {
        a: {
          on: {
            GO: {
              target: "b",
              actions: () => {
                actor.send({ type: "BACK" })
                order.push("GO action finished")
              },
            },
          },
        },
        b: {
          entry: () => {
            order.push("enter b")
          },
          on: {
            BACK: {
              target: "a",
              actions: () => {
                order.push("BACK handled")
              },
            },
          },
        },
      },
    }),
  ).start()

  actor.send({ type: "GO" })
  expect(order).toEqual(["GO action finished", "enter b", "BACK handled"])
  expect(actor.getSnapshot().value).toBe("a")
})

test("a raised event is the causal event of the step it triggers", () => {
  const events: string[] = []
  const actor = createActor(
    setup()({ events: { GO: event(), NEXT: event() } }).createMachine({
      initial: "a",
      states: {
        a: {
          on: {
            GO: {
              target: "b",
              actions: [
                ({ event: received }) => {
                  events.push(`transition: ${received.type}`)
                },
                raise({ type: "NEXT" }),
              ],
            },
          },
        },
        b: {
          entry: ({ event: received }) => {
            events.push(`enter b: ${received.type}`)
          },
          exit: ({ event: received }) => {
            events.push(`exit b: ${received.type}`)
          },
          on: { NEXT: "c" },
        },
        c: {
          entry: ({ event: received }) => {
            events.push(`enter c: ${received.type}`)
          },
        },
      },
    }),
  ).start()

  actor.send({ type: "GO" })
  expect(events).toEqual([
    "transition: GO",
    "enter b: GO",
    "exit b: NEXT",
    "enter c: NEXT",
  ])
})

test("an action that throws stops the actor at its last committed snapshot, and nothing is rolled back", () => {
  const log: string[] = []
  const actor = createActor(createSaver(log))
  const calls: unknown[] = []

  actor.subscribe({
    next: (snapshot) => calls.push(`next:${snapshot.status}`),
    error: (error) => calls.push(error),
    complete: () => calls.push("complete"),
  })
  actor.start()
  actor.send({ type: "SAVE" })

  const snapshot = actor.getSnapshot()

  expect(snapshot.status).toBe("error")
  expect(snapshot.value).toBe("editing")
  expect(snapshot.context.saved).toBe(0) // the planned assignment is not committed
  expect(snapshot.error).toMatchObject({ message: "quota exceeded" })
  expect(log).toEqual([
    "write to server (SAVE)", // already performed, and stays performed
    "service stopped",
  ])
  expect(calls).toEqual(["next:active", "next:error", snapshot.error])

  actor.send({ type: "SAVE" })
  expect(log).toHaveLength(2)
})

test("a throwing guard or exit action also ends the actor in error", () => {
  const { reports, reportError } = captureReports()

  const guard = createActor(
    createMachine({
      initial: "a",
      states: {
        a: {
          on: {
            GO: {
              guard: () => {
                throw new Error("guard failed")
              },
              target: "b",
            },
          },
        },
        b: {},
      },
    }),
    { reportError },
  ).start()

  guard.send({ type: "GO" })
  expect(guard.getSnapshot().status).toBe("error")
  expect(guard.getSnapshot().value).toBe("a")

  const exit = createActor(
    createMachine({
      initial: "a",
      states: {
        a: {
          exit: () => {
            throw new Error("exit failed")
          },
          on: { GO: "b" },
        },
        b: {},
      },
    }),
    { reportError },
  ).start()

  exit.send({ type: "GO" })
  expect(exit.getSnapshot().status).toBe("error")
  expect(exit.getSnapshot().value).toBe("a")
  expect(reports).toHaveLength(2)
})

test("an entry action that throws during start leaves an error snapshot with the initial state", () => {
  const { reports, reportError } = captureReports()

  const actor = createActor(
    createMachine({
      initial: "a",
      states: {
        a: {
          entry: () => {
            throw new Error("entry failed")
          },
        },
      },
    }),
    { reportError },
  )

  actor.start()
  expect(actor.getSnapshot().status).toBe("error")
  expect(actor.getSnapshot().value).toBe("a")
  expect(reports).toHaveLength(1)
})

test("an action that returns a promise is an error, not a background task", () => {
  const { reports, reportError } = captureReports()

  const actor = createActor(
    createMachine({
      initial: "a",
      states: { a: { on: { GO: { actions: async () => "result" } } } },
    }),
    { reportError },
  ).start()

  actor.send({ type: "GO" })
  expect(actor.getSnapshot().status).toBe("error")
  expect(String(actor.getSnapshot().error)).toMatch(/fromPromise\/fromCallback/)
  expect(reports).toHaveLength(1)
})

test("a loop of eventless transitions is an error after 1000 steps, not a hang", () => {
  const { reports, reportError } = captureReports()

  const actor = createActor(
    createMachine({
      id: "loop",
      initial: "idle",
      states: {
        idle: { on: { GO: "a" } },
        a: { always: "b" },
        b: { always: "a" },
      },
    }),
    { reportError },
  ).start()

  actor.send({ type: "GO" })
  expect(actor.getSnapshot().status).toBe("error")
  expect(actor.getSnapshot().value).toBe("idle")
  expect(String(actor.getSnapshot().error)).toMatch(
    /nonsettling macrostep for GO; active=.*1000/,
  )
  expect(reports).toHaveLength(1)
})

test("transition() plans a step without running actions, and rejects foreign snapshots", () => {
  const log: string[] = []
  const machine = createFlow(log)
  const [initial] = initialTransition(machine)

  expect(log).toEqual([])
  const [next, effects] = transition(machine, initial, { type: "SUBMIT" })

  expect(next.value).toEqual({ sending: "waiting" })
  expect(log).toEqual([])
  expect(effects.some((effect) => effect.type === "action")).toBe(true)

  const other = createFlow([])

  expect(() => transition(other, initial, { type: "SUBMIT" })).toThrow(
    /produced by this machine/,
  )
  expect(toggleMachine.id).toBe("toggle")
})

test("raised events are handled in the order they were raised", () => {
  const log: string[] = []
  const actor = createActor(
    setup()({
      events: { GO: event(), FIRST: event(), SECOND: event() },
    }).createMachine({
      initial: "a",
      states: {
        a: {
          on: {
            GO: {
              actions: [raise({ type: "FIRST" }), raise({ type: "SECOND" })],
            },
            FIRST: {
              actions: () => {
                log.push("FIRST")
              },
            },
            SECOND: {
              actions: () => {
                log.push("SECOND")
              },
            },
          },
        },
      },
    }),
  ).start()

  actor.send({ type: "GO" })
  expect(log).toEqual(["FIRST", "SECOND"])
})

test("an exiting state releases its service before the transition actions; an entered state starts it after its entry actions", () => {
  const log: string[] = []
  const service = (label: string) =>
    fromCallback<never, void>(() => {
      log.push(`${label} started`)

      return () => {
        log.push(`${label} stopped`)
      }
    })
  const actor = createActor(
    createMachine({
      initial: "a",
      states: {
        a: {
          invoke: { src: service("a") },
          entry: () => {
            log.push("enter a")
          },
          on: {
            GO: {
              target: "b",
              actions: () => {
                log.push("transition action")
              },
            },
          },
        },
        b: {
          invoke: { src: service("b") },
          entry: () => {
            log.push("enter b")
          },
        },
      },
    }),
  ).start()

  expect(log).toEqual(["enter a", "a started"])
  log.length = 0
  actor.send({ type: "GO" })
  expect(log).toEqual([
    "a stopped",
    "transition action",
    "enter b",
    "b started",
  ])
})

test("a failure discards the events still waiting in the mailbox", () => {
  const { reports, reportError } = captureReports()

  const log: string[] = []
  const later: { send?: () => void } = {}
  const actor = createActor(
    createMachine({
      initial: "a",
      states: {
        a: {
          on: {
            GO: {
              actions: [
                () => later.send?.(),
                () => {
                  throw new Error("boom")
                },
              ],
            },
            LATER: {
              actions: () => {
                log.push("LATER")
              },
            },
          },
        },
      },
    }),
    { reportError },
  ).start()

  later.send = () => actor.send({ type: "LATER" })
  actor.send({ type: "GO" })
  expect(actor.getSnapshot().status).toBe("error")
  expect(log).toEqual([])
  expect(reports).toHaveLength(1)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

test("the causal event is the very object that was sent, through entries, exits and eventless steps", () => {
  const seen: unknown[] = []
  const record = ({ event: received }: { event: unknown }) => {
    seen.push(received)
  }

  const actor = createActor(
    createMachine({
      initial: "a",
      states: {
        a: { exit: record, on: { GO: "b" } },
        b: { entry: record, exit: record, always: "c" },
        c: { entry: record },
      },
    }),
  ).start()
  const sent = { type: "GO" }

  actor.send(sent)
  expect(seen).toHaveLength(4)
  expect(seen.every((received) => received === sent)).toBe(true)
})

test("a throwing assignment ends the actor without committing anything", () => {
  const { reports, reportError } = captureReports()

  const actor = createActor(
    createMachine({
      context: { n: 0 },
      on: {
        GO: {
          actions: assign(() => {
            throw new Error("bad reducer")
          }),
        },
      },
    }),
    { reportError },
  ).start()

  actor.send({ type: "GO" })
  expect(actor.getSnapshot().status).toBe("error")
  expect(actor.getSnapshot().context).toEqual({ n: 0 })
  expect(reports).toHaveLength(1)
})

test("a failing emit listener or inspection callback does not stop the actor", () => {
  const reported: (() => void)[] = []

  vi.stubGlobal("queueMicrotask", (callback: () => void) => {
    reported.push(callback)
  })
  const actor = createActor(
    setup<{ emitted: { type: "notice" } }>()({
      events: { GO: event() },
    }).createMachine({
      initial: "a",
      states: {
        a: { on: { GO: { target: "b", actions: emit({ type: "notice" }) } } },
        b: {},
      },
    }),
    {
      inspect: (record) => {
        if (record.type === "guard" || record.type === "transition")
          throw new Error("inspector failure")
      },
    },
  )

  actor.on("notice", () => {
    throw new Error("listener failure")
  })
  actor.start().send({ type: "GO" })
  expect(actor.getSnapshot().status).toBe("active")
  expect(actor.getSnapshot().value).toBe("b")
  expect(reported.length).toBeGreaterThanOrEqual(2)
})

test("an unobserved failure is reported to the host; an error callback handles it instead", () => {
  const reported: UnhandledActorError[] = []
  const handled: unknown[] = []

  reportFailure(createSaver([]), (error) => reported.push(error)).send({
    type: "SAVE",
  })
  expect(reported).toHaveLength(1)
  expect(reported[0]).toMatchObject({
    machineId: "saver",
    path: "machine.states.editing.on.SAVE.actions",
  })
  expect(reported[0]!.cause).toMatchObject({ message: "quota exceeded" })

  handleFailure(createSaver([]), (error) => handled.push(error)).send({
    type: "SAVE",
  })
  expect(handled).toHaveLength(1)
  expect(reported).toHaveLength(1)
})

test("mutating the frozen context fails with an explanation, assign works", () => {
  const reported: Error[] = []
  const wrong = createActor(cart, { reportError: (e) => reported.push(e) })

  wrong.start().send({ type: "ADD_WRONG" })
  expect(wrong.getSnapshot().status).toBe("error")
  expect(String(wrong.getSnapshot().error)).toContain(
    "machine.states.open.on.ADD_WRONG.actions: context is frozen",
  )
  expect((wrong.getSnapshot().error as Error).cause).toBeInstanceOf(TypeError)

  const right = createActor(cart).start()

  right.send({ type: "ADD" })
  expect(right.getSnapshot().context.items).toEqual(["tea", "coffee"])
})
