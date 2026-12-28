import { expectTypeOf } from "vitest"
import {
  assign,
  createActor,
  createMachine,
  event,
  fromPromise,
  setup,
} from "../src/index.js"
import type {
  ActionArgs,
  CausalEvent,
  DoneActorEvent,
  EventObject,
  InvokeConfig,
} from "../src/index.js"

export function checkedInlineCompletionInference(): void {
  type Context = { count: number; receipt: { receipt: string } | null }
  const save = fromPromise<{ receipt: string }, { id: number }>(
    async ({ input }) => ({ receipt: String(input.id) }),
  )
  const machine = setup<{ context: Context }>()({
    events: { LOAD: event() },
  }).createMachine({
    context: { count: 1, receipt: null },
    invoke: {
      src: save,
      input: ({ context, event: message }) => {
        expectTypeOf(context.count).toEqualTypeOf<number>()
        expectTypeOf(message.type).toEqualTypeOf<
          CausalEvent<{ type: "LOAD" }>["type"]
        >()

        return { id: context.count }
      },
      onDone: {
        guard: ({ event: message }) => {
          expectTypeOf(message.output).toEqualTypeOf<{ receipt: string }>()

          return message.output.receipt.length > 0
        },
        actions: [
          ({ context, event: message }) => {
            expectTypeOf(context.count).toEqualTypeOf<number>()
            expectTypeOf(message.output).toEqualTypeOf<{ receipt: string }>()
            // @ts-expect-error inline completion output retains its shape
            void message.output.missing
          },
          assign<Context, DoneActorEvent<{ receipt: string }>>(
            ({ context, event: message }) => {
              expectTypeOf(context.count).toEqualTypeOf<number>()
              expectTypeOf(message.output).toEqualTypeOf<{ receipt: string }>()
              // @ts-expect-error completion context is readonly
              context.count = 1
              // @ts-expect-error completion output must not become any or unknown
              void message.output.missing

              return { receipt: message.output }
            },
          ),
        ],
      },
      onError: {
        actions: ({ event: message }) => {
          expectTypeOf(message.error).toEqualTypeOf<unknown>()
        },
      },
    },
  })
  const actor = createActor(machine)

  actor.send({ type: "LOAD" })
  // @ts-expect-error invocation completion inference does not add application events
  actor.send({ type: "UNKNOWN" })
  const child = setup({
    types: {} as { input: { id: number }; output: string },
  }).createMachine({ type: "final", output: "child" })

  setup({ types: {} as { context: { receipt: string } } }).createMachine({
    context: { receipt: "" },
    invoke: {
      src: child,
      input: { id: 1 },
      onDone: {
        actions: ({ event: message }) => {
          expectTypeOf(message.output).toEqualTypeOf<string>()
        },
      },
    },
  })
  setup({ types: {} as { context: { receipt: string } } })
    .extend({
      guards: { valid: ({ context }) => context.receipt.length >= 0 },
    })
    .createMachine({
      context: { receipt: "" },
      invoke: {
        src: child,
        input: { id: 1 },
        onDone: {
          guard: "valid",
          actions: ({ event: message }) => {
            expectTypeOf(message.output).toEqualTypeOf<string>()
          },
        },
      },
    })
  createMachine({
    context: { length: 0 },
    invoke: {
      src: fromPromise(async () => "receipt"),
      onDone: {
        actions: ({ event: message }) => {
          expectTypeOf(message.output).toEqualTypeOf<string>()
        },
      },
    },
  })
  setup({ types: {} as { context: { count: number } } }).createMachine({
    context: { count: 0 },
    invoke: {
      src: save,
      input: { id: 1 },
      onDone: {
        actions: ({ event: message }) => {
          // @ts-expect-error source completion cannot become a number
          const count: number = message.output

          void count
        },
      },
    },
  })
  const erased: InvokeConfig<{ count: number }, EventObject> = {
    src: save,
    input: { id: 1 },
    onDone: {
      guard: ({ event: message }) => {
        expectTypeOf(message.output).toEqualTypeOf<unknown>()

        return true
      },
      // @ts-expect-error erased sources must not bypass context-field validation
      actions: assign(({ event: message }) => ({ count: message.output })),
    },
  }

  void erased
  setup({ types: {} as { context: { count: number } } }).createMachine({
    context: { count: 0 },
    // @ts-expect-error callbacks cannot redefine the actual source output
    invoke: {
      src: save,
      input: { id: 1 },
      onDone: {
        actions: (
          _args: ActionArgs<{ count: number }, DoneActorEvent<number>>,
        ) => {},
      },
    },
  })
}

export function checkedMixedCompletionSources(): void {
  const save = fromPromise(async () => ({ receipt: "inline" }))

  setup({
    actors: { load: fromPromise(async () => 42) },
  }).createMachine({
    type: "parallel",
    states: {
      saving: {
        invoke: {
          src: save,
          onDone: {
            actions: ({ event: message }) => {
              expectTypeOf(message.output).toEqualTypeOf<{ receipt: string }>()
            },
          },
        },
      },
      loading: {
        invoke: {
          src: "load",
          onDone: {
            actions: ({ event: message }) => {
              expectTypeOf(message.output).toEqualTypeOf<number>()
            },
          },
        },
      },
    },
  })
}
