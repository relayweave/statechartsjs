import {
  createActor,
  createMachine,
  fromPromise,
  setup,
} from "@relayweave/statecharts"
import { expect, test } from "vitest"
import {
  cartMachine,
  formMachine,
  parseFormEvent,
  safeCartMachine,
} from "./boundaries"

async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve()
}

test("the runtime checks that an event is an object with a type, not that its payload matches its type", () => {
  const actor = createActor(formMachine).start()

  expect(() => actor.send("EDIT" as never)).toThrow(/expected an object/)
  // A payload that violates the declared type is passed straight through.
  actor.send({ type: "EDIT", title: 42 } as never)
  expect(actor.getSnapshot().context.title).toBe(42)
  actor.stop()
})

test("parsing at the boundary keeps untrusted data out of the machine", () => {
  const actor = createActor(formMachine).start()
  const inbound: unknown[] = [
    { type: "EDIT", title: "Valid" },
    { type: "EDIT", title: 42 },
    { type: "EDIT", title: "x".repeat(201) },
    { type: "DROP_TABLE" },
    "EDIT",
    null,
  ]

  for (const raw of inbound) {
    const parsed = parseFormEvent(raw)

    if (parsed) actor.send(parsed)
  }

  expect(actor.getSnapshot().context.title).toBe("Valid")
  expect(parseFormEvent({ type: "SUBMIT", extra: 1 })).toEqual({
    type: "SUBMIT",
  })
  actor.stop()
})

test("context from a factory or static value is isolated per actor", () => {
  const first = createActor(safeCartMachine).start()
  const second = createActor(safeCartMachine).start()

  first.send({ type: "ADD", item: "book" })
  expect(first.getSnapshot().context.items).toEqual(["book"])
  expect(second.getSnapshot().context.items).toEqual([])
  first.stop()
  second.stop()
})

test("mutating context in an action throws and fails the actor without rewriting snapshots", () => {
  const actor = createActor(cartMachine)
  const before = actor.getSnapshot()

  actor.subscribe({ next() {}, error() {}, complete() {} })
  actor.start().send({ type: "ADD", item: "book" })

  expect(actor.getSnapshot().status).toBe("error")
  expect(actor.getSnapshot().error).toBeInstanceOf(TypeError)
  expect(before.context.items).toEqual([])
  expect(Object.isFrozen(before.context.items)).toBe(true)
})

test("a failed actor does not affect another actor from the same machine", () => {
  const first = createActor(cartMachine)
  const second = createActor(cartMachine).start()

  first.subscribe({ next() {}, error() {}, complete() {} })
  first.start().send({ type: "ADD", item: "book" })
  expect(first.getSnapshot().status).toBe("error")
  expect(second.getSnapshot().status).toBe("active")
  expect(second.getSnapshot().context.items).toEqual([])
  second.stop()
})

test("assign returns a new value and leaves earlier snapshots alone", () => {
  const actor = createActor(safeCartMachine).start()
  const before = actor.getSnapshot()

  actor.send({ type: "ADD", item: "book" })
  const after = actor.getSnapshot()

  expect(before.context.items).toEqual([])
  expect(after.context.items).toEqual(["book"])
  expect(after.context).not.toBe(before.context)
  actor.stop()
})

test("guards run whenever they are evaluated, including by snapshot.can()", () => {
  let evaluations = 0
  const machine = setup({
    types: {} as { events: { type: "GO" } },
  }).createMachine({
    initial: "a",
    states: {
      a: {
        on: {
          GO: {
            target: "b",
            guard: () => {
              evaluations++

              return true
            },
          },
        },
      },
      b: {},
    },
  })
  const actor = createActor(machine).start()

  expect(actor.getSnapshot().can({ type: "GO" })).toBe(true)
  expect(evaluations).toBe(1)
  actor.send({ type: "GO" })
  expect(evaluations).toBe(2)
  actor.stop()
})

test("effects: false does not run actions or services, but still runs guards and assignments", () => {
  let actions = 0
  let guards = 0
  let requests = 0
  const machine = setup({
    types: {} as {
      context: { n: number }
      events: { type: "GO" }
    },
    actors: {
      load: fromPromise<void, void>(() => {
        requests++
      }),
    },
  }).createMachine({
    context: { n: 0 },
    initial: "a",
    states: {
      a: {
        on: {
          GO: {
            target: "b",
            guard: () => {
              guards++

              return true
            },
            actions: [
              () => {
                actions++
              },
              (): void => {},
            ],
          },
        },
      },
      b: { invoke: { src: "load" } },
    },
  })
  const simulated = createActor(machine, { effects: false }).start()

  simulated.send({ type: "GO" })
  expect(simulated.getSnapshot().value).toBe("b")
  expect(guards).toBe(1)
  expect([actions, requests]).toEqual([0, 0])
})

test("a failed service is reported once and never retried by the runtime", async () => {
  let attempts = 0
  const actor = createActor(
    createMachine({
      initial: "loading",
      states: {
        loading: {
          invoke: {
            src: fromPromise<void, void>(() => {
              attempts++

              return Promise.reject(new Error("offline"))
            }),
            onError: "failed",
          },
        },
        failed: {},
      },
    }),
  ).start()

  await settle()
  await settle()
  expect(actor.getSnapshot().value).toBe("failed")
  expect(attempts).toBe(1)
  actor.stop()
})

test("unsupported structure is rejected with the path, not approximated", () => {
  expect(() =>
    createMachine({ initial: "a", states: { a: { surprise: true } as never } }),
  ).toThrow(/machine\.states\.a\.surprise.*unsupported field/)
  expect(() =>
    createMachine({ initial: "a", states: { a: { on: { GO: "missing" } } } }),
  ).toThrow(/on\.GO\.target.*unknown/)
  expect(() =>
    createMachine({ initial: "a", states: { a: { on: { "user.*": "a" } } } }),
  ).toThrow(/only exact events and full wildcard/)
  expect(() => createMachine({ onDone: "x" })).toThrow(
    /onDone belongs to a non-root/,
  )
})
