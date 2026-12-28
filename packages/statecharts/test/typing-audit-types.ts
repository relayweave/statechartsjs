import { expectTypeOf } from "vitest"
import {
  assign,
  event,
  fromCallback,
  fromPromise,
  initialTransition,
  payload,
  setup,
  transition,
} from "../src/index.js"
import type { ActorInput, ActorOutput, CausalEvent } from "../src/index.js"

type Context = { count: number }
type Input = { seed: number }
type Added = { readonly type: "ADD" } & { amount: number }
const callback = () => "value"

export function checkedCausalEvents(): void {
  const author = setup<{ context: Context; input: Input }>()({
    events: { ADD: payload<{ amount: number }>() },
  }).extend({
    actions: {
      addWhenApplicable: assign(({ context, event: message }) => ({
        count:
          message.type === "ADD"
            ? context.count + message.amount
            : context.count,
      })),
      inspect: ({ event: message }) => {
        expectTypeOf(message).toEqualTypeOf<CausalEvent<Added>>()
        // @ts-expect-error reusable actions can receive initialization/completion events
        void message.amount
      },
    },
    guards: {
      allowed: ({ event: message }) =>
        message.type === "ADD" && message.amount > 0,
    },
    delays: { wait: ({ context }) => context.count },
  })
  const machine = author.createMachine({
    context: ({ input }) => ({ count: input.seed }),
    entry: ({ event: message }) => {
      // @ts-expect-error initial entry is not guaranteed an application payload
      void message.amount
    },
    on: {
      ADD: {
        actions: assign(({ event: message }) => {
          expectTypeOf(message.amount).toEqualTypeOf<number>()

          return { count: message.amount }
        }),
      },
    },
    always: {
      guard: ({ event: message }) => {
        // @ts-expect-error eventless settling can run on initialization or internal outcomes
        return message.amount > 0
      },
    },
  })

  // @ts-expect-error pure initialization retains required machine input
  initialTransition(machine)
  // @ts-expect-error pure initialization cannot infer a wider input from its argument
  initialTransition(machine, { seed: "wrong" })
  const [initial] = initialTransition(machine, { seed: 1 })

  transition(machine, initial, { type: "ADD", amount: 1 })

  const stream = fromCallback<{ type: "ADD"; amount: string }, void>(() => {})
  const badNamed = setup<{ context: Context }>()({
    events: { ADD: payload<{ amount: number }>() },
    actors: { stream },
  })

  badNamed.createMachine({
    context: { count: 0 },
    // @ts-expect-error service sendBack payloads must fit the parent event contract
    invoke: { src: "stream" },
  })
  author.createMachine({
    context: { count: 0 },
    // @ts-expect-error inline service sendBack payloads must fit the parent event contract
    invoke: { src: stream },
  })
  const valid = fromCallback<Added, void>(({ sendBack }) =>
    sendBack({ type: "ADD", amount: 1 }),
  )

  author.createMachine({ context: { count: 0 }, invoke: { src: valid } })

  const save = fromPromise<string, Input>(async ({ input }) =>
    String(input.seed),
  )
  const saved = setup({ actors: { save } }).createMachine({
    invoke: { src: "save", input: { seed: 1 } },
  })

  saved.provide({
    // @ts-expect-error a callback cannot replace a finite promise contract
    actors: { save: fromCallback<never, Input>(() => {}) },
  })
  expectTypeOf<ActorInput<typeof save>>().toEqualTypeOf<Input>()
  expectTypeOf<ActorOutput<typeof save>>().toEqualTypeOf<string>()
  expectTypeOf<ActorOutput<typeof valid>>().toEqualTypeOf<void>()
  expectTypeOf<ActorInput<typeof valid>>().toEqualTypeOf<void>()
  const functionOutput = fromPromise<() => string>(() => () => "receipt")

  expectTypeOf<ActorOutput<typeof functionOutput>>().toEqualTypeOf<
    () => string
  >()

  // @ts-expect-error payload validity is checked across every union member
  payload<{ value: number } | { type: "HIDDEN"; value: number }>()
  // @ts-expect-error an array union member is not an event object payload
  payload<{ value: number } | readonly number[]>()
  // @ts-expect-error a callable union member is not an event object payload
  payload<{ value: number } | (() => void)>()
  payload<{ value: number } | { message: string }>()
  // @ts-expect-error descriptors are constructor-owned tokens, not lookalike objects
  setup({ events: { FORGED: { kind: "relayweave.event" } } })
  const cloned = { ...event() }

  // @ts-expect-error spreading a token does not retain its validated identity
  setup({ events: { CLONED: cloned } })
  type PayloadConstructor = abstract new () => { value: string }
  // @ts-expect-error class constructors are functions, not event object payloads
  payload<PayloadConstructor>()
  // @ts-expect-error assignments return context records, not primitive values
  assign(() => 1)
  // @ts-expect-error arrays are not context records
  assign(() => [1, 2])
  // @ts-expect-error function values are not context records
  assign(() => () => 1)
  // @ts-expect-error object-mapper shorthand cannot itself be an array
  assign([1, 2])
  // @ts-expect-error context reducers are synchronous, even without a declared context
  assign(async () => ({ count: 1 }))
  // @ts-expect-error function-valued fields need a mapper returning the function
  assign<{ callback: () => string }, Added>({ callback })
  assign<{ callback: () => string }, Added>({ callback: () => callback })
  // @ts-expect-error required context fields cannot be fabricated by an omitted initializer
  setup<{ context: Context }>()({}).createMachine({
    initial: "ready",
    states: { ready: {} },
  })
  // @ts-expect-error a declared finite output needs a root output definition
  setup<{ output: string }>()({}).createMachine({ type: "final" })
  // @ts-expect-error explicit undefined cannot satisfy required context
  setup<{ context: Context }>()({}).createMachine({ context: undefined })
  setup<{ output: string }>()({}).createMachine({
    type: "final",
    // @ts-expect-error explicit undefined cannot satisfy required finite output
    output: undefined,
  })
  // @ts-expect-error static null context is normalized to {}, not retained as null
  setup<{ context: null }>()({}).createMachine({ context: null })
  setup<{ context: null }>()({}).createMachine({ context: () => null })
  setup<{ context: { count?: number } }>()({}).createMachine({})
  setup<{ output: (() => string) | undefined }>()({}).createMachine({
    // @ts-expect-error function outputs need a mapper returning the function
    output: () => "value",
  })
  setup<{ output: () => string }>()({}).createMachine({
    type: "final",
    output: () => () => "value",
  })
}
