import { expectTypeOf } from "vitest"
import {
  assign,
  createActor,
  createMachine,
  emit,
  fromPromise,
  setup,
} from "../src/index.js"
import type {
  ActionRef,
  CausalEvent,
  DoneActorEvent,
  RestoreOptions,
} from "../src/index.js"

type Context = {
  result: { receipt: string } | null
  error: string | null
  pending: { id: string } | null
  visibility: "private" | "team"
  count: number
}
type Event = { type: "EDIT"; id: string } | { type: "RESET" } | { type: "SAVE" }

export function checkedContextualAssignments(): void {
  const machine = setup({
    types: {} as { context: Context; events: Event },
    actors: {
      save: fromPromise<{ receipt: string }, { id: string }>(
        async ({ input }) => ({ receipt: input.id }),
      ),
      load: fromPromise(async () => 1),
    },
    actions: {
      clearError: assign(() => ({ error: null })),
      clearPending: assign({ pending: null }),
    },
  }).createMachine({
    context: {
      result: null,
      error: null,
      pending: null,
      visibility: "private",
      count: 0,
    },
    initial: "editing",
    entry: [assign(() => ({ error: null })), assign({ result: null })],
    exit: assign({ count: ({ context }) => context.count + 1 }),
    states: {
      editing: {
        on: {
          EDIT: {
            actions: assign(({ context, event }) => ({
              pending: { id: event.id },
              count: context.count + 1,
              visibility: "team",
            })),
          },
          RESET: {
            actions: [
              assign(() => ({ error: null, pending: null })),
              assign({ visibility: "private" }),
            ],
          },
          SAVE: {
            target: "saving",
            actions: assign({
              pending: ({ context }) => ({
                id: context.pending?.id ?? "draft",
              }),
            }),
          },
        },
      },
      saving: {
        invoke: {
          src: "save",
          input: ({ context }) => ({ id: context.pending?.id ?? "draft" }),
          onDone: {
            target: "editing",
            actions: assign(({ event }) => {
              expectTypeOf(event.output).toEqualTypeOf<{ receipt: string }>()

              return { result: event.output, error: null, pending: null }
            }),
          },
          onError: {
            target: "editing",
            actions: assign(({ event }) => ({
              error:
                event.error instanceof Error
                  ? event.error.message
                  : "Save failed",
              pending: null,
            })),
          },
        },
      },
      loading: {
        invoke: {
          src: "load",
          onDone: {
            target: "editing",
            actions: assign(({ event }) => {
              expectTypeOf(event.output).toEqualTypeOf<number>()

              return { count: event.output, error: null }
            }),
          },
        },
      },
    },
  })
  const actor = createActor(machine)

  actor.send({ type: "EDIT", id: "draft" })
  // @ts-expect-error required event payload remains mandatory
  actor.send({ type: "EDIT" })
  // @ts-expect-error no string-event shorthand
  actor.send("RESET")
}

export function checkedSameLiteralSetupInference(): void {
  const machine = setup({
    types: {} as {
      context: { count: number }
      events: { type: "ADD"; amount: number }
    },
    actions: {
      add: ({ context, event }) => {
        expectTypeOf(context.count).toEqualTypeOf<number>()

        if (event.type === "ADD")
          expectTypeOf(event.amount).toEqualTypeOf<number>()

        void context
        void event
      },
    },
    guards: {
      canAdd: ({ context, event }) => {
        expectTypeOf(context.count).toEqualTypeOf<number>()

        if (event.type === "ADD")
          expectTypeOf(event.amount).toEqualTypeOf<number>()

        return event.type === "ADD" && context.count + event.amount >= 0
      },
    },
    delays: {
      settle: ({ context, event }) => {
        expectTypeOf(context.count).toEqualTypeOf<number>()

        if (event.type === "ADD")
          expectTypeOf(event.amount).toEqualTypeOf<number>()

        return context.count + (event.type === "ADD" ? event.amount : 0)
      },
    },
  }).createMachine({
    context: { count: 0 },
    initial: "active",
    states: {
      active: {
        on: { ADD: { guard: "canAdd", actions: "add" } },
        after: { settle: "done" },
      },
      done: { type: "final" },
    },
  })

  void machine
}

export function checkedAssignmentSafety(): void {
  const actions: ActionRef<Context, Event>[] = []

  // @ts-expect-error reducers cannot replace a number with a string
  actions.push(assign(({ context }) => ({ count: String(context.count) })))
  // @ts-expect-error a nonnullable number cannot be cleared
  actions.push(assign(() => ({ count: null })))
  // @ts-expect-error mapped assignments retain property types
  actions.push(assign({ count: "wrong" }))
  // @ts-expect-error literal context unions cannot widen
  actions.push(assign({ visibility: "public" }))
  const resets: ActionRef<Context, Extract<Event, { type: "RESET" }>>[] = []

  // @ts-expect-error RESET has no EDIT payload
  resets.push(assign(({ event }) => ({ pending: { id: event.id } })))
  // @ts-expect-error mapper results retain the machine property type
  actions.push(assign({ count: ({ context }) => String(context.count) }))
  actions.push(
    assign(({ context }) => {
      // @ts-expect-error input context remains readonly
      context.count = 1

      return { error: null }
    }),
  )
}

export function checkedStandaloneAssignments(): void {
  const inferred = assign(() => ({ count: 1 }))
  const mapped = assign({ count: 2 })
  const typed = assign<{ count: number }, CausalEvent<{ type: "INC" }>>(
    ({ context }) => ({
      count: context.count + 1,
    }),
  )

  createMachine<{ count: number }, { type: "INC" }>({
    context: { count: 0 },
    entry: [inferred, mapped, typed],
  })
}

export function checkedNamedMapperContext(): void {
  setup({
    types: {} as { context: Context; events: Event },
  })
    .extend({
      actions: {
        increment: assign({ count: ({ context }) => context.count + 1 }),
        rememberEdit: assign(({ context, event }) => ({
          pending: event.type === "EDIT" ? { id: event.id } : context.pending,
          count: context.count + 1,
        })),
      },
    })
    .createMachine({
      context: {
        result: null,
        error: null,
        pending: null,
        visibility: "private",
        count: 0,
      },
    })
}

export function checkedCompletionAndRecoveryTypes(): void {
  setup({
    types: {} as { context: Context; events: Event },
    actors: {
      save: fromPromise<{ receipt: string }, void>(async () => ({
        receipt: "saved",
      })),
    },
  }).createMachine({
    context: {
      result: null,
      error: null,
      pending: null,
      visibility: "private",
      count: 0,
    },
    invoke: {
      src: "save",
      onDone: {
        actions: assign(({ event }) => ({
          result: event.output,
          pending: null,
          error: null,
        })),
      },
    },
  })
  const done: ActionRef<Context, DoneActorEvent<{ receipt: string }>>[] = []

  // @ts-expect-error completion outputs cannot replace a numeric context property
  done.push(assign(({ event }) => ({ count: event.output })))
  done.push(
    // @ts-expect-error the service output has no missing property
    assign(({ event }) => ({ result: { receipt: event.output.missing } })),
  )
  const restore: RestoreOptions<Context> = {
    context: (_value) => ({
      result: null,
      error: null,
      pending: null,
      visibility: "private",
      count: 0,
    }),
    restartInvocations: (_invocation, context) => {
      // @ts-expect-error a recovery policy cannot mutate decoded context
      context.count = 1

      // @ts-expect-error decoded root context has no arbitrary property
      return context.approved
    },
  }

  void restore
}

export function checkedInvocationArrayInference(): void {
  const child = setup({ types: {} as { output: string } }).createMachine({
    type: "final",
    output: "child",
  })
  const services = setup({
    types: {} as { context: Context; events: Event },
    actors: {
      save: fromPromise<{ receipt: string }, { id: string }>(
        async ({ input }) => ({ receipt: input.id }),
      ),
      load: fromPromise<number, void>(async () => 42),
      child,
    },
  }).extend({
    actions: {
      increment: assign(({ context }) => ({ count: context.count + 1 })),
    },
  })

  services.createMachine({
    context: {
      result: null,
      error: null,
      pending: null,
      visibility: "private",
      count: 0,
    },
    invoke: [
      {
        onDone: [
          {
            guard: ({ event }) => {
              expectTypeOf(event.output).toEqualTypeOf<{ receipt: string }>()

              return event.output.receipt.length > 0
            },
            actions: [
              assign({ result: ({ event }) => event.output, error: null }),
              "increment",
            ],
          },
        ],
        src: "save",
        input: { id: "draft" },
      },
      {
        src: "load",
        onDone: {
          actions: assign(({ event }) => {
            expectTypeOf(event.output).toEqualTypeOf<number>()

            return { count: event.output }
          }),
        },
      },
      {
        src: "child",
        onDone: {
          actions: assign(({ event }) => {
            expectTypeOf(event.output).toEqualTypeOf<string>()

            return { error: event.output }
          }),
        },
      },
    ],
  })
  services.createMachine({
    context: {
      result: null,
      error: null,
      pending: null,
      visibility: "private",
      count: 0,
    },
    invoke: {
      src: "save",
      input: { id: "draft" },
      onDone: {
        actions: assign(({ event }) => ({
          // @ts-expect-error output is tied to save, not another registered service
          result: { receipt: event.output.missing },
        })),
      },
    },
  })
  services.createMachine({
    context: {
      result: null,
      error: null,
      pending: null,
      visibility: "private",
      count: 0,
    },
    invoke: {
      src: "save",
      input: { id: "draft" },
      // @ts-expect-error an object completion cannot use another actor's number output contract
      onDone: { actions: assign(({ event }) => ({ count: event.output })) },
    },
  })
  services.createMachine({
    context: {
      result: null,
      error: null,
      pending: null,
      visibility: "private",
      count: 0,
    },
    invoke: {
      src: "load",
      // @ts-expect-error a number completion cannot use another actor's object output contract
      onDone: { actions: assign(({ event }) => ({ result: event.output })) },
    },
  })
  services.createMachine({
    context: {
      result: null,
      error: null,
      pending: null,
      visibility: "private",
      count: 0,
    },
    // @ts-expect-error save cannot borrow the no-input service contract
    invoke: { src: "save" },
  })
  services.createMachine({
    context: {
      result: null,
      error: null,
      pending: null,
      visibility: "private",
      count: 0,
    },
    // @ts-expect-error required input is still checked with multiple actors
    invoke: { src: "save", input: { id: 42 } },
  })
  services.extend({
    // @ts-expect-error extensions cannot replace or erase actor input contracts
    actors: { save: fromPromise(async () => 1) },
  })
  services.extend({
    actions: {
      // @ts-expect-error reducers cannot assign an incompatible context property
      invalid: assign(() => ({ count: "wrong" })),
      invalidEvent: assign(({ event }) => ({
        // @ts-expect-error event must be narrowed before using EDIT payload
        pending: { id: event.id },
      })),
    },
  })
}

export function checkedExtendedModelTypes(): void {
  const author = setup({
    types: {} as {
      context: { value: number }
      events: { type: "SET"; value: number }
      input: { initial: number }
      output: { value: number }
      emitted: { type: "changed"; value: number }
    },
  }).extend({
    actions: {
      update: assign(({ context, event }) => ({
        value: event.type === "SET" ? event.value : context.value,
      })),
      announce: emit(({ context }) => ({
        type: "changed",
        value: context.value,
      })),
    },
  })
  const machine = author.createMachine({
    context: ({ input }) => ({ value: input.initial }),
    output: ({ context }) => ({ value: context.value }),
    on: { SET: { actions: ["update", "announce"] } },
  })
  const actor = createActor(machine, { input: { initial: 1 } })

  actor.on("changed", (event) => {
    expectTypeOf(event.value).toEqualTypeOf<number>()
  })
  expectTypeOf(actor.getSnapshot().output).toEqualTypeOf<
    { value: number } | undefined
  >()
  // @ts-expect-error extension must not erase required initial input
  createActor(machine)
  // @ts-expect-error extension must not widen the initial input payload
  createActor(machine, { input: { initial: "wrong" } })
  // @ts-expect-error extension must not erase event payloads
  actor.send({ type: "SET" })
  author.extend({
    actions: {
      // @ts-expect-error extension retains emitted event payloads
      invalid: emit({ type: "changed", value: "wrong" }),
    },
  })
}

export function checkedRegisteredImplementationNames(): void {
  const author = setup({
    types: {} as { context: { count: number }; events: { type: "GO" } },
    actions: {
      record: ({ context }) => {
        const count: number = context.count

        void count
      },
    },
    actors: { fetch: fromPromise<number, void>(async () => 1) },
    guards: { positive: ({ context }) => context.count > 0 },
    delays: { short: ({ context }) => context.count + 1 },
  }).extend({
    actions: { clear: assign({ count: 0 }) },
  })
  const machine = author.createMachine({
    context: { count: 1 },
    entry: ["record", "clear"],
    on: { GO: { guard: "positive", actions: "record" } },
    invoke: {
      src: "fetch",
      onDone: { guard: "positive", actions: "record" },
      onError: { guard: "positive", actions: "clear" },
    },
    after: { short: "finished" },
    states: { finished: { type: "final" } },
  })

  machine.provide({
    actions: {
      record: ({ context }) => {
        expectTypeOf(context.count).toEqualTypeOf<number>()
      },
      clear: assign({ count: 0 }),
    },
    guards: { positive: ({ context }) => context.count > 0 },
    delays: { short: ({ context }) => context.count + 10 },
  })
  // @ts-expect-error state actions must reference a setup/extend registration
  author.createMachine({ context: { count: 1 }, entry: "recrod" })
  author.createMachine({
    context: { count: 1 },
    on: {
      // @ts-expect-error transition guards must reference a registered guard
      GO: { guard: "positve" },
    },
  })
  author.createMachine({
    context: { count: 1 },
    // @ts-expect-error string after keys must reference a registered delay
    after: { shrot: "finished" },
    states: { finished: { type: "final" } },
  })
  author.createMachine({
    context: { count: 1 },
    // @ts-expect-error invocation completion handlers validate action names
    invoke: {
      src: "fetch",
      onDone: {
        actions: "recrod",
      },
    },
  })
  author.createMachine({
    context: { count: 1 },
    // @ts-expect-error invocation errors validate guard names
    invoke: {
      src: "fetch",
      onError: {
        guard: "positve",
      },
    },
  })
  // @ts-expect-error provisions cannot add unknown action names
  machine.provide({ actions: { missing: () => {} } })
  // @ts-expect-error provisions cannot add unknown guard names
  machine.provide({ guards: { missing: () => true } })
  // @ts-expect-error provisions cannot add unknown delay names
  machine.provide({ delays: { missing: 10 } })
  // @ts-expect-error actor provisions retain their registration names
  machine.provide({ actors: { missing: fromPromise(async () => 1) } })
}

export function checkedCompletionContextAssignment(): void {
  const action: ActionRef<{ count: number }, DoneActorEvent<number>> = assign(
    ({ context }) => ({ count: context.count + 1 }),
  )

  void action
}
