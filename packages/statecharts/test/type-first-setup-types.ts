import { expectTypeOf } from "vitest"
import {
  assign,
  createActor,
  emit,
  event,
  fromPromise,
  initialTransition,
  payload,
  setup,
  transition,
} from "../src/index.js"
import type { EventFrom } from "../src/index.js"
import { defineCheck } from "../src/verification.js"

type Context = { count: number; receipt: string | null }
type Input = { seed: number }
type Output = { count: number }
type Saved = { type: "saved"; receipt: string }

export function checkedTypeFirstSetup(): void {
  const typed = setup<{
    context: Context
    input: Input
    output: Output
    emitted: Saved
  }>()
  const save = fromPromise<{ receipt: string }, { id: string }>(
    async ({ input }) => ({ receipt: input.id }),
  )
  const author = typed({
    events: {
      ADD: payload<{ amount: number }>(),
      SAVE: payload<{ id: string }>(),
      RESET: event(),
    },
    actors: { save },
    actions: {
      record: ({ context, event: message }) => {
        expectTypeOf(context).toEqualTypeOf<Readonly<Context>>()

        if (message.type === "ADD")
          expectTypeOf(message.amount).toEqualTypeOf<number>()
      },
    },
    guards: {
      allowed: ({ context, event: message }) => {
        expectTypeOf(context.count).toEqualTypeOf<number>()

        if (message.type === "SAVE")
          expectTypeOf(message.id).toEqualTypeOf<string>()

        return context.count >= 0
      },
    },
    delays: { settle: ({ context }) => context.count },
  }).extend({
    actions: {
      increment: assign(({ context, event: message }) => ({
        count: context.count + (message.type === "ADD" ? message.amount : 0),
      })),
      reset: assign(() => ({ receipt: null })),
      publish: emit(({ context }) => ({
        type: "saved",
        receipt: context.receipt ?? "",
      })),
    },
  })
  const machine = author.createMachine({
    context: ({ input }) => {
      expectTypeOf(input).toEqualTypeOf<Input>()

      return { count: input.seed, receipt: null }
    },
    output: ({ context }) => ({ count: context.count }),
    initial: "ready",
    states: {
      ready: {
        on: {
          ADD: { actions: ["increment", "record"] },
          RESET: { actions: "reset" },
          SAVE: { guard: "allowed", target: "saving" },
        },
      },
      saving: {
        invoke: {
          src: "save",
          input: ({ event: message }) => ({
            id: message.type === "SAVE" ? message.id : "initial",
          }),
          onDone: {
            target: "ready",
            actions: [
              assign(({ event: message }) => {
                expectTypeOf(message.output).toEqualTypeOf<{
                  receipt: string
                }>()

                return { receipt: message.output.receipt }
              }),
              "publish",
            ],
          },
        },
        after: { settle: "done" },
      },
      done: { type: "final" },
    },
  })
  const actor = createActor(machine, { input: { seed: 1 } })
  const message: EventFrom<typeof machine> = { type: "SAVE", id: "request" }

  actor.send(message)
  actor.send({ type: "ADD", amount: 1 })
  actor.on("saved", (value) => {
    expectTypeOf(value.receipt).toEqualTypeOf<string>()
  })
  expectTypeOf(actor.getSnapshot().context).toEqualTypeOf<Readonly<Context>>()
  expectTypeOf(actor.getSnapshot().output).toEqualTypeOf<Output | undefined>()
  // @ts-expect-error required input cannot disappear between authoring stages
  createActor(machine)
  // @ts-expect-error input fields keep their declared types
  createActor(machine, { input: { seed: "wrong" } })
  // @ts-expect-error event-map payloads remain required
  actor.send({ type: "SAVE" })
  // @ts-expect-error event payload types remain precise
  actor.send({ type: "ADD", amount: "wrong" })
  // @ts-expect-error unregistered events cannot enter through the builder
  actor.send({ type: "UNKNOWN" })
  // @ts-expect-error emitted-event names retain their contract
  actor.on("missing", () => {})
  const [snapshot] = initialTransition(machine, { seed: 1 })

  transition(machine, snapshot, { type: "SAVE", id: "checked" })
  // @ts-expect-error pure execution uses the same required event payloads
  transition(machine, snapshot, { type: "SAVE" })
  defineCheck(machine, {
    name: "Type-first verification",
    inputs: [{ seed: 1 }],
    events: [{ type: "SAVE", id: "checked" }],
    invariants: { count: (current) => current.context.count >= 0 },
    bounds: { depth: 1, executions: 10 },
  })
  author.createMachine({
    context: { count: 0, receipt: null },
    output: ({ context }) => ({ count: context.count }),
    // @ts-expect-error required named-service input is retained
    invoke: { src: "save" },
  })
  author.createMachine({
    context: { count: 0, receipt: null },
    output: ({ context }) => ({ count: context.count }),
    // @ts-expect-error unknown implementation names remain rejected
    entry: "missing",
  })
  author.createMachine({
    context: { count: 0, receipt: null },
    output: ({ context }) => ({ count: context.count }),
    // @ts-expect-error context fields cannot be widened by assignments
    entry: assign(() => ({ count: "wrong" })),
  })
  author.createMachine({
    context: { count: 0, receipt: null },
    // @ts-expect-error output retains its declared shape
    output: "wrong",
  })
  author.createMachine({
    context: { count: 0, receipt: null },
    output: ({ context }) => ({ count: context.count }),
    // @ts-expect-error emitted payloads keep their declared field types
    entry: emit({ type: "saved", receipt: 42 }),
  })
  const needsToken = fromPromise<
    { receipt: string },
    { id: string; token: string }
  >(async ({ input }) => ({ receipt: input.id }))

  machine.provide({
    // @ts-expect-error provisions cannot strengthen service input requirements
    actors: { save: needsToken },
  })

  const other = typed({ events: { CLEAR: event() } }).createMachine({
    context: { count: 0, receipt: null },
    output: ({ context }) => ({ count: context.count }),
    on: { CLEAR: { actions: assign({ receipt: null }) } },
  })

  createActor(other, { input: { seed: 1 } }).send({ type: "CLEAR" })
  // @ts-expect-error reusing a type declaration does not merge independent event maps
  createActor(other, { input: { seed: 1 } }).send({ type: "SAVE", id: "wrong" })
}

export function checkedTypeFirstUnionEvents(): void {
  type Events = { type: "EDIT"; title: string } | { type: "RESET" }
  const machine = setup<{
    context: { title: string }
    events: Events
  }>()({}).createMachine({
    context: { title: "" },
    on: {
      EDIT: {
        actions: assign(({ event: message }) => ({ title: message.title })),
      },
    },
  })

  createActor(machine).send({ type: "EDIT", title: "typed" })
  // @ts-expect-error handwritten event contracts retain required payloads too
  createActor(machine).send({ type: "EDIT" })
  // @ts-expect-error an explicit event union cannot be replaced by an event map
  setup<{ events: Events }>()({ events: { GO: event() } })
  // @ts-expect-error type-first declarations cannot be replaced in the options stage
  setup<{ context: Context }>()({ types: {} })
  // @ts-expect-error unknown contract fields are not silently ignored
  setup<{ context: Context; typo: string }>()
  // @ts-expect-error events must be object messages
  setup<{ events: string }>()
  // @ts-expect-error emitted events must be object messages
  setup<{ emitted: string }>()
  // @ts-expect-error event maps retain nonempty/literal-key checks
  setup<{ context: Context }>()({ events: {} })
  const widened: Record<string, ReturnType<typeof event>> = { GO: event() }

  // @ts-expect-error widened maps cannot silently accept arbitrary event names
  setup<{ context: Context }>()({ events: widened })
}
