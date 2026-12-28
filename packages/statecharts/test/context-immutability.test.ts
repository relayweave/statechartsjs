import { expect, it } from "vitest"
import {
  assign,
  createActor,
  createMachine,
  initialTransition,
  setup,
  transition,
  restoreActor,
} from "../src/index.js"
import type { Snapshot } from "../src/index.js"

const noop = () => 1

type Cart = { items: { sku: string; qty: number }[]; meta: { tags: string[] } }

const cart = setup({
  types: {} as {
    context: Cart
    events: { type: "ADD"; sku: string } | { type: "MUTATE" }
    input: { sku: string }
  },
}).createMachine({
  id: "cart",
  version: "1",
  context: ({ input }) => ({
    items: [{ sku: input.sku, qty: 1 }],
    meta: { tags: ["new"] },
  }),
  on: {
    ADD: {
      actions: assign(({ context, event }) => ({
        items: [...context.items, { sku: event.sku, qty: 1 }],
      })),
    },
    MUTATE: {
      actions: assign(({ context }) => {
        ;(context.items as Cart["items"]).push({ sku: "x", qty: 1 })

        return { items: context.items }
      }),
    },
  },
})

it("freezes initial and assigned context so earlier snapshots cannot be rewritten", () => {
  const actor = createActor(cart, { input: { sku: "a" } }).start()
  const first = actor.getSnapshot()

  expect(() =>
    (first.context.items as Cart["items"]).push({ sku: "x", qty: 1 }),
  ).toThrow(TypeError)
  expect(() => {
    ;(first.context.items[0] as { qty: number }).qty = 9
  }).toThrow(TypeError)
  expect(() => (first.context.meta.tags as string[]).push("y")).toThrow(
    TypeError,
  )

  actor.send({ type: "ADD", sku: "b" })
  const second = actor.getSnapshot()

  expect(first.context.items).toEqual([{ sku: "a", qty: 1 }])
  expect(second.context.items.map((item) => item.sku)).toEqual(["a", "b"])
  expect(Object.isFrozen(second.context.items[1])).toBe(true)
  // Untouched subtrees are shared, not copied.
  expect(second.context.meta).toBe(first.context.meta)
  actor.stop()
})

it("fails the actor when an assignment mutates committed context", () => {
  const actor = createActor(cart, { input: { sku: "a" } })

  actor.subscribe({ next() {}, error() {}, complete() {} })
  actor.start().send({ type: "MUTATE" })
  expect(actor.getSnapshot().status).toBe("error")
  expect(actor.getSnapshot().context.items).toEqual([{ sku: "a", qty: 1 }])
})

it("gives every actor its own frozen copy of static context", () => {
  const machine = createMachine({ context: { list: [1] as number[] } })
  const left = createActor(machine).start().getSnapshot().context
  const right = createActor(machine).start().getSnapshot().context

  expect(left.list).not.toBe(right.list)
  expect(Object.isFrozen(left.list)).toBe(true)
})

it("freezes pure planning results and restored context", () => {
  const [initial] = initialTransition(cart, { sku: "p" })
  const [next] = transition(cart, initial, { type: "ADD", sku: "q" })

  expect(Object.isFrozen((next as Snapshot<Cart>).context.items)).toBe(true)

  const live = createActor(cart, { input: { sku: "r" } }).start()
  const restored = restoreActor(cart, {
    snapshot: JSON.parse(
      JSON.stringify(live.getPersistedSnapshot()),
    ) as unknown,
    restore: { context: (value) => value as Cart },
  })

  expect(Object.isFrozen(restored.getSnapshot().context.items[0])).toBe(true)
  live.stop()
})

it("freezes subtrees of shallowly frozen values and leaves class instances, maps and functions alone", () => {
  class Counter {
    count = 0
  }
  const shallow = Object.freeze({ inner: { value: 1 } })
  const counter = new Counter()
  const map = new Map([["k", { v: 1 }]])
  const actor = createActor(
    createMachine({ context: () => ({ shallow, counter, map, fn: noop }) }),
  ).start()
  const context = actor.getSnapshot().context

  expect(Object.isFrozen(context.shallow.inner)).toBe(true)
  expect(Object.isFrozen(context.counter)).toBe(false)
  expect(Object.isFrozen(context.map)).toBe(false)
  expect(Object.isFrozen(context.fn)).toBe(false)
  context.counter.count++
  context.map.set("z", { v: 2 })
  expect(actor.getSnapshot().context.counter.count).toBe(1)
  actor.stop()
})

it("handles cyclic plain data without looping", () => {
  const node: { self?: unknown } = {}

  node.self = node
  const actor = createActor(
    createMachine({ context: () => ({ node }) }),
  ).start()

  expect(Object.isFrozen(actor.getSnapshot().context.node)).toBe(true)
  actor.stop()
})
