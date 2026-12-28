import {
  createActor,
  createMachine,
  event,
  raise,
  setup,
  type Clock,
} from "@relayweave/statecharts"
import { expect, test } from "vitest"
import {
  checkoutMachine,
  intakeMachine,
  kioskMachine,
  sessionMachine,
  uploadMachine,
  wizardMachine,
} from "./states-and-transitions"

test("sibling, child-relative and #id targets resolve from the source state", () => {
  const actor = createActor(wizardMachine).start()

  expect(actor.getSnapshot().value).toEqual({ account: "email" })
  actor.send({ type: "NEXT" })
  expect(actor.getSnapshot().value).toEqual({ account: "password" })
  actor.send({ type: "NEXT" })
  expect(actor.getSnapshot().value).toBe("plan")
  actor.send({ type: "BACK" })
  expect(actor.getSnapshot().value).toEqual({ account: "password" })

  const skipping = createActor(wizardMachine).start()

  skipping.send({ type: "SKIP" })
  expect(skipping.getSnapshot().value).toEqual({ account: "password" })
  skipping.send({ type: "ABORT" })
  expect(skipping.getSnapshot().value).toBe("aborted")
  expect(skipping.getSnapshot().status).toBe("done")
})

test("an unknown target is rejected when the machine is created, with its path", () => {
  expect(() =>
    createMachine({ initial: "a", states: { a: { on: { GO: "missing" } } } }),
  ).toThrow(/a\.on\.GO\.target.*missing/)
  expect(() =>
    createMachine({ initial: "a", states: { a: { on: { GO: "" } } } }),
  ).toThrow(/target must not be empty/)
})

test("inferred definitions reject a misspelled sibling target at compile time", () => {
  expect(() =>
    setup()({ events: { GO: event() } }).createMachine({
      initial: "a",
      states: {
        a: {
          // @ts-expect-error "mising" is not a sibling of "a"
          on: { GO: "mising" },
        },
        missing: {},
      },
    }),
  ).toThrow(/mising/)
})

test("ordered guarded alternatives: the first enabled one wins, a rejected guard never consumes the event", () => {
  const actor = createActor(checkoutMachine).start()

  actor.send({ type: "CHECKOUT" })
  expect(actor.getSnapshot().value).toBe("cart")
  expect(actor.getSnapshot().can({ type: "CHECKOUT" })).toBe(false)

  actor.send({ type: "ADD" })
  expect(actor.getSnapshot().can({ type: "CHECKOUT" })).toBe(true)
  actor.send({ type: "CHECKOUT" })
  expect(actor.getSnapshot().value).toBe("standardShipping")

  actor.send({ type: "BACK" })
  actor.send({ type: "ADD" })
  actor.send({ type: "ADD" })
  expect(actor.getSnapshot().context.total).toBe(120)
  actor.send({ type: "CHECKOUT" })
  expect(actor.getSnapshot().value).toBe("freeShipping")
})

test("guards after the first enabled alternative are not evaluated", () => {
  const log: string[] = []
  const guard = (name: string, result: boolean) => () => {
    log.push(name)

    return result
  }

  const actor = createActor(
    createMachine({
      initial: "a",
      states: {
        a: {
          on: {
            GO: [
              { guard: guard("first", false), target: "wrong" },
              { guard: guard("second", true), target: "right" },
              { guard: guard("third", true), target: "wrong" },
            ],
          },
        },
        right: {},
        wrong: {},
      },
    }),
  ).start()

  actor.send({ type: "GO" })
  expect(actor.getSnapshot().value).toBe("right")
  expect(log).toEqual(["first", "second"])
})

test("a rejected guard falls back to the parent, a forbidden handler does not", () => {
  const log: string[] = []
  const build = (child: object) =>
    createActor(
      createMachine({
        initial: "group",
        on: {
          GO: {
            actions: () => {
              log.push("root")
            },
          },
        },
        states: {
          group: {
            initial: "leaf",
            states: { leaf: { on: { GO: child } } },
          },
        },
      }),
    ).start()

  build({ guard: () => false, target: "leaf" }).send({ type: "GO" })
  expect(log).toEqual(["root"])

  log.length = 0
  build(undefined as never).send({ type: "GO" })
  expect(log).toEqual([])
})

test("targetless, self-target and reenter differ in which lifecycle actions run", () => {
  const actor = createActor(sessionMachine).start()
  const context = () => actor.getSnapshot().context

  expect(context()).toEqual({
    sessionEntered: 1,
    sessionExited: 0,
    stepEntered: 1,
    touches: 0,
  })

  actor.send({ type: "NEXT" })
  expect(actor.getSnapshot().value).toEqual({ active: "step2" })
  expect(context().stepEntered).toBe(2)

  // targetless: only the action runs
  actor.send({ type: "TOUCH" })
  expect(actor.getSnapshot().value).toEqual({ active: "step2" })
  expect(context()).toMatchObject({
    sessionEntered: 1,
    sessionExited: 0,
    stepEntered: 2,
    touches: 1,
  })

  // self-target: children restart, the source is retained
  actor.send({ type: "RESTART" })
  expect(actor.getSnapshot().value).toEqual({ active: "step1" })
  expect(context()).toMatchObject({
    sessionEntered: 1,
    sessionExited: 0,
    stepEntered: 3,
  })

  // reenter: the source exits and enters as well
  actor.send({ type: "REENTER" })
  expect(actor.getSnapshot().value).toEqual({ active: "step1" })
  expect(context()).toMatchObject({
    sessionEntered: 2,
    sessionExited: 1,
    stepEntered: 4,
  })
})

test("self-target without reenter keeps an atomic state's lifecycle, reenter runs it again", () => {
  const log: string[] = []
  const state = (extra: object) => ({
    entry: () => {
      log.push("enter")
    },
    exit: () => {
      log.push("exit")
    },
    ...extra,
  })
  const run = (extra: object) => {
    log.length = 0
    const actor = createActor(
      createMachine({ initial: "a", states: { a: state(extra) } }),
    ).start()

    actor.send({ type: "GO" })

    return [...log]
  }

  expect(run({ on: { GO: "a" } })).toEqual(["enter"])
  expect(
    run({
      on: {
        GO: {
          target: "a",
          actions: () => {
            log.push("action")
          },
        },
      },
    }),
  ).toEqual(["enter", "action"])
  expect(run({ on: { GO: { target: "a", reenter: true } } })).toEqual([
    "enter",
    "exit",
    "enter",
  ])
})

test("an explicit forbidden handler blocks the root fallback and disables the event", () => {
  const actor = createActor(uploadMachine).start()
  const canCancel = () => actor.getSnapshot().can({ type: "CANCEL" })

  expect(canCancel()).toBe(true) // idle: the root handler applies
  actor.send({ type: "START" })
  expect(canCancel()).toBe(true) // uploading: the root handler applies
  actor.send({ type: "FINISH" })
  expect(actor.getSnapshot().value).toBe("finalizing")
  expect(canCancel()).toBe(false)

  actor.send({ type: "CANCEL" })
  expect(actor.getSnapshot().value).toBe("finalizing")
  actor.send({ type: "COMPLETE" })
  expect(actor.getSnapshot().value).toBe("complete")

  const early = createActor(uploadMachine).start()

  early.send({ type: "START" })
  early.send({ type: "CANCEL" })
  expect(early.getSnapshot().value).toBe("cancelled")
})

test("a wildcard runs after the exact handler and before every ancestor", () => {
  const actor = createActor(kioskMachine).start()

  // `welcome` has a wildcard, so it also swallows RESET (a root handler).
  actor.send({ type: "RESET" })
  actor.send({ type: "BROWSE" })
  expect(actor.getSnapshot().value).toBe("welcome")
  expect(actor.getSnapshot().context.ignored).toBe(2)
  expect(actor.getSnapshot().can({ type: "BROWSE" })).toBe(true)

  // The exact START handler wins over the wildcard.
  actor.send({ type: "START" })
  expect(actor.getSnapshot().value).toBe("browsing")
  expect(actor.getSnapshot().context.ignored).toBe(2)

  // Without a wildcard in `browsing`, the root RESET handler is reachable.
  actor.send({ type: "RESET" })
  expect(actor.getSnapshot().value).toBe("welcome")
})

test("a rejected exact guard falls through to the wildcard of the same state", () => {
  const log: string[] = []
  const actor = createActor(
    setup()({ events: { GO: event() } }).createMachine({
      initial: "a",
      states: {
        a: {
          on: {
            GO: { guard: () => false, target: "b" },
            "*": {
              actions: ({ event: received }) => {
                log.push(received.type)
              },
            },
          },
        },
        b: {},
      },
    }),
  ).start()

  actor.send({ type: "GO" })
  expect(log).toEqual(["GO"])
  expect(actor.getSnapshot().value).toBe("a")
})

test("a handler with neither target nor actions does not make an event available", () => {
  const actor = createActor(
    createMachine({
      initial: "a",
      states: { a: { on: { EMPTY: {}, ACT: { actions: () => {} } } } },
    }),
  ).start()

  expect(actor.getSnapshot().can({ type: "EMPTY" })).toBe(false)
  expect(actor.getSnapshot().can({ type: "ACT" })).toBe(true)
  expect(actor.getSnapshot().can({ type: "UNKNOWN" })).toBe(false)
})

test("an unhandled event is ignored: the snapshot stays and subscribers are not called", () => {
  const actor = createActor(checkoutMachine).start()
  const seen: unknown[] = []

  actor.subscribe((snapshot) => seen.push(snapshot.value))

  const before = actor.getSnapshot()

  actor.send({ type: "BACK" })
  expect(actor.getSnapshot()).toBe(before)
  expect(actor.getSnapshot().value).toBe("cart")
  expect(seen).toEqual(["cart"])
})

test("eventless transitions settle before subscribers see anything, and raised events follow them", () => {
  const actor = createActor(intakeMachine)
  const seen: unknown[] = []

  actor.subscribe((snapshot) =>
    seen.push([snapshot.value, snapshot.context.audited]),
  )
  actor.start()
  actor.send({ type: "SUBMIT" })
  expect(seen).toEqual([
    ["waiting", false],
    ["routine", true],
  ])

  actor.send({ type: "BACK" })
  actor.send({ type: "BUMP" })
  actor.send({ type: "BUMP" })
  actor.send({ type: "SUBMIT" })
  expect(actor.getSnapshot().value).toBe("urgent")
  expect(actor.getSnapshot().context).toEqual({ priority: 8, audited: true })
  expect(seen.flat().includes("triage")).toBe(false)
})

test("an eventless loop that never settles stops the actor with an error", () => {
  const actor = createActor(
    createMachine({
      id: "loop",
      initial: "idle",
      states: { idle: { on: { GO: "spin" } }, spin: { always: "spin" } },
    }),
  ).start()
  const errors: unknown[] = []

  actor.subscribe({ error: (error) => errors.push(error) })
  actor.send({ type: "GO" })
  expect(actor.getSnapshot().status).toBe("error")
  expect(String(errors[0])).toMatch(/nonsettling.*1000/)
})

test("events are objects: send rejects a bare string", () => {
  const actor = createActor(checkoutMachine).start()

  expect(() => actor.send("ADD" as never)).toThrow(TypeError)
  expect(() => actor.send({} as never)).toThrow(TypeError)
  expect(() => actor.send({ type: 1 } as never)).toThrow(TypeError)
  expect(actor.getSnapshot().context.total).toBe(0)
})

test("only the full wildcard is supported, not patterns", () => {
  expect(() =>
    createMachine({
      initial: "a",
      states: { a: { on: { "user.*": "b" } }, b: {} },
    }),
  ).toThrow(/only exact events and full wildcard/)
})

test("can() evaluates guards but runs no actions", () => {
  const log: string[] = []
  const actor = createActor(
    createMachine({
      initial: "a",
      states: {
        a: {
          on: {
            GO: {
              guard: () => {
                log.push("guard")

                return true
              },
              target: "b",
              actions: () => {
                log.push("action")
              },
            },
          },
        },
        b: {},
      },
    }),
  ).start()

  expect(actor.getSnapshot().can({ type: "GO" })).toBe(true)
  expect(log).toEqual(["guard"])
  expect(actor.getSnapshot().value).toBe("a")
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

test("a self-target keeps the source's timer running, reenter restarts it", () => {
  const build = (clock: ManualClock, reenter: boolean) =>
    createActor(
      createMachine({
        initial: "active",
        states: {
          active: {
            initial: "one",
            after: { 100: "expired" },
            on: { AGAIN: { target: "active", reenter } },
            states: { one: {} },
          },
          expired: { type: "final" },
        },
      }),
      { clock },
    ).start()

  const kept = new ManualClock()
  const retained = build(kept, false)

  kept.advance(60)
  retained.send({ type: "AGAIN" })
  kept.advance(40)
  expect(retained.getSnapshot().value).toBe("expired")

  const restarted = new ManualClock()
  const reentered = build(restarted, true)

  restarted.advance(60)
  reentered.send({ type: "AGAIN" })
  restarted.advance(40)
  expect(reentered.getSnapshot().value).toEqual({ active: "one" })
  restarted.advance(60)
  expect(reentered.getSnapshot().value).toBe("expired")
})

test("a raised event is handled before an event already waiting in the mailbox", () => {
  const log: string[] = []
  const later: { send?: () => void } = {}
  const machine = setup()({
    events: { GO: event(), RAISED: event(), SENT: event() },
  }).createMachine({
    initial: "a",
    states: {
      a: {
        on: {
          GO: {
            actions: [() => later.send?.(), raise({ type: "RAISED" })],
          },
          RAISED: {
            actions: () => {
              log.push("RAISED")
            },
          },
          SENT: {
            actions: () => {
              log.push("SENT")
            },
          },
        },
      },
    },
  })
  const actor = createActor(machine).start()

  later.send = () => actor.send({ type: "SENT" })
  actor.send({ type: "GO" })
  expect(log).toEqual(["RAISED", "SENT"])
})
