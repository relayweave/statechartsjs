import { assign, createActor, createMachine } from "@relayweave/statecharts"
import { expect, test } from "vitest"
import {
  Money,
  addLineFromRequest,
  factoryPrice,
  invoiceMachine,
  isLine,
  profileMachine,
  sendInvoice,
  staticPrice,
  tagMachine,
} from "./context-and-data"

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

test("assign forms: a function patch, a map of reducers, a map of values", () => {
  const actor = createActor(profileMachine).start()

  actor.send({ type: "RENAME", name: "Grace" })
  actor.send({ type: "SAVE" })
  actor.send({ type: "SAVE" })
  expect(actor.getSnapshot().context).toEqual({
    name: "Grace",
    settings: { theme: "light", density: "comfortable" },
    saves: 2,
  })

  actor.send({ type: "RESET" })
  expect(actor.getSnapshot().context.name).toBe("Ada")
  expect(actor.getSnapshot().context.saves).toBe(0)
})

test("a nested update copies the object it changes and keeps the rest", () => {
  const actor = createActor(profileMachine).start()
  const before = actor.getSnapshot().context

  actor.send({ type: "TOGGLE_THEME" })
  const after = actor.getSnapshot().context

  expect(after.settings).toEqual({ theme: "dark", density: "comfortable" })
  expect(after.settings).not.toBe(before.settings)
  expect(before.settings.theme).toBe("light")
})

test("a patch replaces whole keys: assigning a key does not merge into it", () => {
  const machine = createMachine<{
    settings: { theme: string; density: string }
  }>({
    context: { settings: { theme: "light", density: "compact" } },
    entry: assign({ settings: { theme: "dark" } as never }),
  })

  expect(createActor(machine).getSnapshot().context.settings).toEqual({
    theme: "dark",
  })
})

test("assignments in one list run in order and each sees the previous result", () => {
  const machine = createMachine<{ n: number }>({
    context: { n: 1 },
    entry: [
      assign(({ context }) => ({ n: context.n + 1 })),
      assign(({ context }) => ({ n: context.n * 10 })),
    ],
  })

  expect(createActor(machine).getSnapshot().context.n).toBe(20)
})

test("an assignment that returns something other than an object stops the actor", () => {
  const { reports, reportError } = captureReports()

  const actor = createActor(
    createMachine({
      initial: "a",
      context: { n: 0 },
      states: {
        a: { on: { GO: { actions: assign((() => 5) as never) } } },
      },
    }),
    { reportError },
  ).start()

  actor.send({ type: "GO" })
  expect(actor.getSnapshot().status).toBe("error")
  expect(String(actor.getSnapshot().error)).toMatch(
    /assignment must return a context object/,
  )
  expect(actor.getSnapshot().context).toEqual({ n: 0 })
  expect(reports).toHaveLength(1)
})

test("an asynchronous assignment is rejected, not awaited", () => {
  const { reports, reportError } = captureReports()

  const actor = createActor(
    createMachine({
      initial: "a",
      context: { n: 0 },
      states: {
        a: {
          on: { GO: { actions: assign((async () => ({ n: 1 })) as never) } },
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

test("input reaches the context factory, and output is computed when the actor completes", () => {
  const actor = createActor(invoiceMachine, {
    input: { customer: "Acme", currency: "USD" },
  }).start()

  expect(actor.getSnapshot().context).toEqual({
    customer: "Acme",
    currency: "USD",
    lines: [],
  })
  expect(actor.getSnapshot().output).toBeUndefined()
  expect(sendInvoice()).toEqual({ customer: "Acme", total: 60 })
})

test("input is required by the types when the machine declares it", () => {
  expect(() =>
    // @ts-expect-error the machine needs `input: { customer }`
    createActor(invoiceMachine),
  ).toThrow(TypeError)
})

test("each actor gets its own copy of a static context", () => {
  const machine = createMachine<{ list: number[] }>({ context: { list: [1] } })
  const first = createActor(machine).start()
  const second = createActor(machine).start()

  expect(first.getSnapshot().context.list).toEqual([1])
  expect(first.getSnapshot().context.list).not.toBe(
    second.getSnapshot().context.list,
  )
})

test("a static context holding a class instance is rejected, a factory keeps it", () => {
  const built = createActor(factoryPrice).getSnapshot().context.price

  expect(() => staticPrice()).toThrow(
    /machine\.context\.price: is a Money instance.*context factory/,
  )
  expect(built).toBeInstanceOf(Money)
  expect(built.format()).toBe("5.00")
})

test("a static context that cannot be copied is rejected when the machine is created", () => {
  expect(() =>
    createMachine<{ run: () => void }>({
      context: { run: () => {} },
    }),
  ).toThrow(/machine\.context\.run: is a function/)
})

test("mutating context in place throws and the actor fails; copying leaves earlier snapshots untouched", () => {
  const actor = createActor(tagMachine)
  const initial = actor.getSnapshot()

  actor.subscribe({ next() {}, error() {}, complete() {} })
  actor.start().send({ type: "ADD_WRONG", tag: "a" })
  expect(actor.getSnapshot().status).toBe("error")
  expect(actor.getSnapshot().error).toBeInstanceOf(TypeError)
  expect(initial.context.tags).toEqual([])

  const safe = createActor(tagMachine).start()
  const safeInitial = safe.getSnapshot()

  safe.send({ type: "ADD_RIGHT", tag: "a" })
  expect(safeInitial.context.tags).toEqual([])
  expect(safe.getSnapshot().context.tags).toEqual(["a"])
})

test("plain context is deep-frozen: typed readonly and rejected at runtime", () => {
  const snapshot = createActor(profileMachine).start().getSnapshot()

  expect(Object.isFrozen(snapshot)).toBe(true)
  expect(Object.isFrozen(snapshot.context)).toBe(true)
  expect(Object.isFrozen(snapshot.context.settings)).toBe(true)

  expect(() => {
    // @ts-expect-error context fields are readonly in the type
    snapshot.context.name = "x"
  }).toThrow(TypeError)
  expect(() => {
    // @ts-expect-error nested fields are readonly too
    snapshot.context.settings.theme = "dark"
  }).toThrow(TypeError)
})

test("class instances in context are not frozen", () => {
  const price = createActor(factoryPrice).getSnapshot().context.price

  expect(Object.isFrozen(price)).toBe(false)
})

test("send checks the shape of an event, not its payload", () => {
  const actor = createActor(invoiceMachine, {
    input: { customer: "Acme" },
  }).start()

  actor.send({
    type: "ADD_LINE",
    line: { sku: "A-1", qty: "lots", price: Number.NaN },
  } as never)
  expect(actor.getSnapshot().context.lines).toEqual([
    { sku: "A-1", qty: "lots", price: Number.NaN },
  ])
})

test("a boundary function keeps invalid data out of the machine", () => {
  const actor = createActor(invoiceMachine, {
    input: { customer: "Acme" },
  }).start()

  expect(isLine({ sku: "A-1", qty: 2, price: 30 })).toBe(true)
  expect(addLineFromRequest(actor, { sku: "A-1", qty: "lots", price: 1 })).toBe(
    false,
  )
  expect(addLineFromRequest(actor, null)).toBe(false)
  expect(actor.getSnapshot().context.lines).toEqual([])
  expect(addLineFromRequest(actor, { sku: "A-1", qty: 2, price: 30 })).toBe(
    true,
  )
  expect(actor.getSnapshot().context.lines).toHaveLength(1)
})

test("input is not validated at runtime either", () => {
  const actor = createActor(invoiceMachine, {
    // @ts-expect-error `customer` must be a string
    input: { customer: 5 },
  })

  expect(actor.getSnapshot().context.customer).toBe(5)
})

test("parts of the context an assignment does not touch are shared between snapshots", () => {
  const actor = createActor(profileMachine).start()
  const before = actor.getSnapshot().context

  actor.send({ type: "RENAME", name: "Grace" })

  const after = actor.getSnapshot().context

  expect(after).not.toBe(before)
  expect(after.settings).toBe(before.settings)
  expect(before.name).toBe("Ada")
})
