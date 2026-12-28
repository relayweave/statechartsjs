import { expectTypeOf } from "vitest"
import { assign, createActor, createMachine, setup } from "../src/index.js"
import type { ReadonlyContext } from "../src/index.js"

type Cart = {
  items: string[]
  user: { name: string; tags: string[] }
  pair: [number, string[]]
  lookup: Record<string, number[]>
}
type Events = { type: "ADD"; item: string } | { type: "RESET" }

class Gateway {
  readonly calls: string[] = []
  send(message: string): void {
    this.calls.push(message)
  }
}

export function snapshotsAndCallbacksSeeDeeplyReadonlyData(): void {
  const author = setup<{ context: Cart; events: Events; output: number }>()({
    guards: {
      hasItems: ({ context }) => {
        // @ts-expect-error guards cannot mutate context arrays
        context.items.push("x")

        return context.items.length > 0
      },
    },
  })
  const machine = author.createMachine({
    context: {
      items: [],
      user: { name: "", tags: [] },
      pair: [0, []],
      lookup: {},
    },
    entry: ({ context }) => {
      // @ts-expect-error top-level arrays are readonly
      context.items.push("x")
      // @ts-expect-error nested properties are readonly
      context.user.name = "changed"
      // @ts-expect-error arrays nested in objects are readonly
      context.user.tags.push("t")
      // @ts-expect-error tuples are readonly
      context.pair[0] = 1
      // @ts-expect-error arrays nested in tuples are readonly
      context.pair[1].push("t")
      // @ts-expect-error record values are readonly
      context.lookup.next = []
      // @ts-expect-error arrays in records are readonly
      context.lookup.next?.push(1)
      expectTypeOf(context.items).toEqualTypeOf<readonly string[]>()
      expectTypeOf(context.pair).toEqualTypeOf<
        readonly [number, readonly string[]]
      >()
    },
    output: ({ context }) => {
      // @ts-expect-error output mappers see readonly context
      context.items.length = 0

      return context.items.length
    },
    initial: "idle",
    states: { idle: {} },
  })
  const snapshot = createActor(machine).getSnapshot()

  snapshot.context.items.map((item) => item.length)
  // @ts-expect-error snapshot context is readonly
  snapshot.context.items.push("x")
  // @ts-expect-error snapshot context is readonly
  snapshot.context.user.name = "changed"
  expectTypeOf(snapshot.context).toEqualTypeOf<ReadonlyContext<Cart>>()
}

export function assignAcceptsValuesBuiltFromReadonlyContext(): void {
  const author = setup<{ context: Cart; events: Events }>()({})

  author.createMachine({
    context: {
      items: [],
      user: { name: "", tags: [] },
      pair: [0, []],
      lookup: {},
    },
    on: {
      ADD: {
        actions: [
          assign(({ context, event }) => ({
            items: [...context.items, event.item],
          })),
          assign(({ context }) => ({ items: context.items })),
          assign(({ context }) => ({
            user: { ...context.user, tags: context.user.tags },
          })),
          assign(({ context }) => ({
            pair: [context.pair[0] + 1, []] as const,
          })),
          assign({
            items: ({ context }) => context.items.slice(1),
            user: ({ context }) => context.user,
          }),
          assign(({ context }) => context),
        ],
      },
    },
    initial: "idle",
    states: { idle: {} },
  })
  author.createMachine({
    context: {
      items: [],
      user: { name: "", tags: [] },
      pair: [0, []],
      lookup: {},
    },
    on: {
      // @ts-expect-error assigned values keep the declared element type
      ADD: { actions: assign({ items: [1] }) },
    },
    initial: "idle",
    states: { idle: {} },
  })
}

export function inputMappersAndDelaysSeeReadonlyContext(): void {
  const author = setup<{ context: Cart; events: Events }>()({
    delays: {
      backoff: ({ context }) => {
        // @ts-expect-error delay resolvers cannot mutate context
        context.items.push("x")

        return context.items.length * 10
      },
    },
  })

  author.createMachine({
    context: {
      items: [],
      user: { name: "", tags: [] },
      pair: [0, []],
      lookup: {},
    },
    initial: "waiting",
    states: { waiting: { after: { backoff: "waiting" } } },
  })
}

export function valuesWithBehaviorStayUsable(): void {
  const machine = createMachine({
    context: {
      gateway: new Gateway(),
      started: new Date(0),
      seen: new Map<string, string[]>(),
      controller: new AbortController(),
      data: { tags: [] as string[] },
    },
    entry: ({ context }) => {
      context.gateway.send("ping")
      context.gateway.calls.push("allowed: class instances are not wrapped")
      context.started.getTime()
      context.seen.set("a", [])
      context.controller.abort()
      // @ts-expect-error plain data next to behavior is still readonly
      context.data.tags.push("x")
    },
    initial: "idle",
    states: { idle: {} },
  })
  const { gateway } = createActor(machine).getSnapshot().context

  expectTypeOf(gateway).toEqualTypeOf<Gateway>()
}

export function readonlyContextLeavesNonDataAlone(): void {
  expectTypeOf<ReadonlyContext<number>>().toEqualTypeOf<number>()
  expectTypeOf<ReadonlyContext<string | null>>().toEqualTypeOf<string | null>()
  expectTypeOf<ReadonlyContext<unknown>>().toEqualTypeOf<unknown>()
  expectTypeOf<ReadonlyContext<() => void>>().toEqualTypeOf<() => void>()
  expectTypeOf<ReadonlyContext<{ a: number[] } | undefined>>().toEqualTypeOf<
    { readonly a: readonly number[] } | undefined
  >()
}
