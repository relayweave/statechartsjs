import { describe, expect, it } from "vitest"
import * as engine from "../src/index.js"

type Fixture = {
  name: string
  build: (log: string[]) => object
  events: readonly { type: string }[]
  initial: unknown
  expected: readonly unknown[]
  status?: "active" | "done"
  log: readonly string[]
}

const fixtures: Fixture[] = [
  {
    initial: { form: "edit" },
    name: "sibling transition retains parent lifecycle",
    build: (log: string[]) => ({
      initial: "form",
      states: {
        form: {
          initial: "edit",
          entry: () => {
            log.push("form+")
          },
          exit: () => {
            log.push("form-")
          },
          states: {
            edit: {
              exit: () => {
                log.push("edit-")
              },
              on: { NEXT: "review" },
            },
            review: {
              entry: () => {
                log.push("review+")
              },
            },
          },
        },
      },
    }),
    events: [{ type: "NEXT" }],
    expected: [{ form: "review" }],
    log: ["form+", "edit-", "review+"],
  },
  {
    name: "rejected child guard bubbles to root handler",
    initial: { form: "edit" },
    build: () => ({
      initial: "form",
      on: { GO: ".done" },
      states: {
        form: {
          initial: "edit",
          states: {
            edit: { on: { GO: { guard: () => false, target: "review" } } },
            review: {},
          },
        },
        done: {},
      },
    }),
    events: [{ type: "GO" }],
    expected: ["done"],
    log: [],
  },
  {
    name: "explicit forbidden child handler consumes event",
    initial: "form",
    build: () => ({
      initial: "form",
      on: { GO: ".done" },
      states: { form: { on: { GO: undefined } }, done: {} },
    }),
    events: [{ type: "GO" }],
    expected: ["form"],
    log: [],
  },
  {
    name: "targetless ancestor retains descendants",
    initial: { form: "edit" },
    build: (log: string[]) => ({
      initial: "form",
      states: {
        form: {
          initial: "edit",
          entry: () => {
            log.push("form+")
          },
          exit: () => {
            log.push("form-")
          },
          on: {
            EDIT: {
              actions: () => {
                log.push("edit")
              },
            },
          },
          states: {
            edit: {
              entry: () => {
                log.push("child+")
              },
              exit: () => {
                log.push("child-")
              },
            },
          },
        },
      },
    }),
    events: [{ type: "EDIT" }],
    expected: [{ form: "edit" }],
    log: ["form+", "child+", "edit"],
  },
  {
    name: "self target without reentry retains state lifecycle",
    initial: "a",
    build: (log: string[]) => ({
      initial: "a",
      states: {
        a: {
          entry: () => {
            log.push("a+")
          },
          exit: () => {
            log.push("a-")
          },
          on: { GO: "a" },
        },
      },
    }),
    events: [{ type: "GO" }],
    expected: ["a"],
    log: ["a+"],
  },
  {
    name: "explicit reentry exits and enters source",
    initial: "a",
    build: (log: string[]) => ({
      initial: "a",
      states: {
        a: {
          entry: () => {
            log.push("a+")
          },
          exit: () => {
            log.push("a-")
          },
          on: { GO: { target: "a", reenter: true } },
        },
      },
    }),
    events: [{ type: "GO" }],
    expected: ["a"],
    log: ["a+", "a-", "a+"],
  },
  {
    name: "parallel regions take compatible transitions together",
    initial: { document: "draft", connection: "offline" },
    build: () => ({
      type: "parallel" as const,
      states: {
        document: {
          initial: "draft",
          states: { draft: { on: { GO: "review" } }, review: {} },
        },
        connection: {
          initial: "offline",
          states: { offline: { on: { GO: "online" } }, online: {} },
        },
      },
    }),
    events: [{ type: "GO" }],
    expected: [{ document: "review", connection: "online" }],
    log: [],
  },
  {
    name: "cross-tree absolute target resolves stable id",
    initial: { form: "edit" },
    build: () => ({
      id: "cross",
      initial: "form",
      states: {
        form: { initial: "edit", states: { edit: { on: { GO: "#result" } } } },
        result: { id: "result", initial: "ready", states: { ready: {} } },
      },
    }),
    events: [{ type: "GO" }],
    expected: [{ result: "ready" }],
    log: [],
  },
  {
    name: "compound completion propagates",
    initial: { work: "pending" },
    status: "done",
    build: () => ({
      initial: "work",
      states: {
        work: {
          initial: "pending",
          onDone: "done",
          states: {
            pending: { on: { GO: "finished" } },
            finished: { type: "final" as const },
          },
        },
        done: { type: "final" as const },
      },
    }),
    events: [{ type: "GO" }],
    expected: ["done"],
    log: [],
  },
  {
    name: "parallel completion waits for every region",
    initial: { work: { a: "pending", b: "pending" } },
    status: "done",
    build: () => ({
      initial: "work",
      states: {
        work: {
          type: "parallel" as const,
          onDone: "done",
          states: {
            a: {
              initial: "pending",
              states: {
                pending: { on: { A: "done" } },
                done: { type: "final" as const },
              },
            },
            b: {
              initial: "pending",
              states: {
                pending: { on: { B: "done" } },
                done: { type: "final" as const },
              },
            },
          },
        },
        done: { type: "final" as const },
      },
    }),
    events: [{ type: "A" }, { type: "B" }],
    expected: [{ work: { a: "done", b: "pending" } }, "done"],
    log: [],
  },
  {
    name: "shallow history restores immediate child and its initial descendant",
    initial: { work: "one" },
    build: () => ({
      id: "history",
      initial: "work",
      states: {
        work: {
          initial: "one",
          on: { CLOSE: "closed" },
          states: {
            hist: { type: "history" as const, history: "shallow" as const },
            one: { on: { NEXT: "two" } },
            two: { initial: "a", states: { a: { on: { NEXT: "b" } }, b: {} } },
          },
        },
        closed: { on: { OPEN: "work.hist" } },
      },
    }),
    events: [
      { type: "NEXT" },
      { type: "NEXT" },
      { type: "CLOSE" },
      { type: "OPEN" },
    ],
    expected: [
      { work: { two: "a" } },
      { work: { two: "b" } },
      "closed",
      { work: { two: "a" } },
    ],
    log: [],
  },
  {
    name: "deep history restores full descendant configuration",
    initial: { work: "one" },
    build: () => ({
      id: "history",
      initial: "work",
      states: {
        work: {
          initial: "one",
          on: { CLOSE: "closed" },
          states: {
            hist: { type: "history" as const, history: "deep" as const },
            one: { on: { NEXT: "two" } },
            two: { initial: "a", states: { a: { on: { NEXT: "b" } }, b: {} } },
          },
        },
        closed: { on: { OPEN: "work.hist" } },
      },
    }),
    events: [
      { type: "NEXT" },
      { type: "NEXT" },
      { type: "CLOSE" },
      { type: "OPEN" },
    ],
    expected: [
      { work: { two: "a" } },
      { work: { two: "b" } },
      "closed",
      { work: { two: "b" } },
    ],
    log: [],
  },
  {
    name: "initial eventless routing settles before notification",
    initial: "ready",
    build: (log: string[]) => ({
      initial: "route",
      states: {
        route: {
          entry: () => {
            log.push("route+")
          },
          always: "ready",
          exit: () => {
            log.push("route-")
          },
        },
        ready: {
          entry: () => {
            log.push("ready+")
          },
        },
      },
    }),
    events: [],
    expected: [],
    log: ["route+", "route-", "ready+"],
  },
  {
    name: "history default resolves before a configuration has been recorded",
    initial: "closed",
    build: () => ({
      initial: "closed",
      states: {
        work: {
          initial: "one",
          states: {
            hist: { type: "history" as const, target: "two" },
            one: {},
            two: { initial: "a", states: { a: {} } },
          },
        },
        closed: { on: { OPEN: "work.hist" } },
      },
    }),
    events: [{ type: "OPEN" }],
    expected: [{ work: { two: "a" } }],
    log: [],
  },
  {
    name: "first conflicting parallel exit wins in definition order",
    initial: { work: { a: "one", b: "one" } },
    build: (log: string[]) => ({
      initial: "work",
      states: {
        work: {
          type: "parallel" as const,
          states: {
            a: {
              initial: "one",
              states: {
                one: {
                  on: {
                    GO: {
                      target: "#outside",
                      actions: () => {
                        log.push("a")
                      },
                    },
                  },
                },
              },
            },
            b: {
              initial: "one",
              states: {
                one: {
                  on: {
                    GO: {
                      target: "two",
                      actions: () => {
                        log.push("b")
                      },
                    },
                  },
                },
                two: {},
              },
            },
          },
        },
        outside: { id: "outside" },
      },
    }),
    events: [{ type: "GO" }],
    expected: ["outside"],
    log: ["a"],
  },
  {
    name: "ordered alternatives evaluate until first enabled candidate",
    initial: "a",
    build: (log: string[]) => ({
      initial: "a",
      states: {
        a: {
          on: {
            GO: [
              {
                guard: () => {
                  log.push("false")

                  return false
                },
                target: "wrong",
              },
              {
                guard: () => {
                  log.push("true")

                  return true
                },
                target: "ready",
              },
              {
                guard: () => {
                  log.push("unreached")

                  return true
                },
                target: "wrong",
              },
            ],
          },
        },
        ready: {},
        wrong: {},
      },
    }),
    events: [{ type: "GO" }],
    expected: ["ready"],
    log: ["false", "true"],
  },
  {
    name: "parallel ancestor fallback evaluates each candidate guard once",
    initial: { work: { a: {}, b: {} } },
    build: (log: string[]) => ({
      initial: "work",
      on: {
        GO: {
          guard: () => {
            log.push("root")

            return true
          },
          target: ".done",
        },
      },
      states: {
        work: {
          type: "parallel" as const,
          on: {
            GO: {
              guard: () => {
                log.push("parent")

                return false
              },
              target: "#done",
            },
          },
          states: { a: {}, b: {} },
        },
        done: { id: "done" },
      },
    }),
    events: [{ type: "GO" }],
    expected: ["done"],
    log: ["parent", "root"],
  },
]

describe("statechart behavior contracts", () => {
  for (const fixture of fixtures) {
    it(`${fixture.name}`, () => {
      const log: string[] = []
      const actor = engine
        .createActor(engine.createMachine(fixture.build(log)))
        .start()

      expect(actor.getSnapshot().value).toEqual(fixture.initial)
      fixture.events.forEach((event, index) => {
        actor.send(event)
        expect(actor.getSnapshot().value).toEqual(fixture.expected[index])
        expect(actor.getSnapshot().status).toBe(
          index === fixture.events.length - 1
            ? (fixture.status ?? "active")
            : "active",
        )
      })
      expect(actor.getSnapshot().status).toBe(fixture.status ?? "active")
      expect(actor.getSnapshot().context).toEqual({})
      expect(log).toEqual(fixture.log)
      actor.stop()
    })
  }
})

const capabilityDefinition = (log: string[]) => ({
  initial: "a",
  states: {
    a: {
      on: {
        BLOCKED: undefined,
        PING: { actions: () => log.push("effect") },
        SELF: "a",
        NEXT: "b",
      },
    },
    b: {},
  },
})

it("previews enabled transitions without executing imperative actions", () => {
  const log: string[] = []
  const actor = engine
    .createActor(engine.createMachine(capabilityDefinition(log)))
    .start()

  for (const type of ["BLOCKED", "PING", "SELF", "NEXT", "UNKNOWN"])
    expect(actor.getSnapshot().can({ type })).toBe(
      type === "PING" || type === "SELF" || type === "NEXT",
    )

  expect(log).toEqual([])
  expect(actor.getSnapshot().value).toBe("a")
  actor.stop()
})
