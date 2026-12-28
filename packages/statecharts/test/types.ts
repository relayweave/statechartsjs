import {
  assign,
  createActor,
  createMachine,
  emit,
  fromCallback,
  fromPromise,
  initialTransition,
  raise,
  setup,
  transition,
  type EventObject,
  restoreActor,
} from "../src/index.js"

const form = setup({
  types: {} as {
    context: { title: string; revision: number }
    events: { type: "EDIT"; title: string } | { type: "SAVE"; revision: number }
    input: { title: string }
    output: string
  },
  guards: { valid: ({ context }) => context.title.length > 0 },
}).createMachine({
  context: ({ input }) => ({ title: input.title, revision: 0 }),
  initial: "editing",
  output: ({ context }) => context.title,
  states: {
    editing: {
      on: {
        EDIT: { actions: assign(({ event }) => ({ title: event.title })) },
        SAVE: {
          guard: "valid",
          target: "saved",
          actions: assign(({ event }) => ({ revision: event.revision })),
        },
      },
    },
    saved: { type: "final" },
  },
})

export function checkedConsumer(): void {
  const actor = createActor(form, { input: { title: "Review" } })

  actor.send({ type: "EDIT", title: "Ready" })
  actor.send({ type: "SAVE", revision: 3 })
  const title: string = actor.getSnapshot().context.title
  const output: string | undefined = actor.getSnapshot().output

  void title
  void output
  // @ts-expect-error payload is mandatory
  actor.send({ type: "EDIT" })
  // @ts-expect-error invalid payload type
  actor.send({ type: "SAVE", revision: "three" })
  // @ts-expect-error unknown event is rejected
  actor.send({ type: "DELETE" })
  // @ts-expect-error no string shorthand
  actor.send("SAVE")
  // @ts-expect-error typed actor input is required
  createActor(form)
  // @ts-expect-error typed actor input fields are checked
  createActor(form, { input: { title: 12 } })
}

fromPromise<{ receipt: string }, { document: string }>(
  async ({ input, signal }) => {
    const document: string = input.document
    const aborted: boolean = signal.aborted

    void aborted
    // @ts-expect-error invocation input cannot grow unchecked fields
    void input.missing

    return { receipt: document }
  },
)
// @ts-expect-error promise result must conform to declared output
fromPromise<{ receipt: string }, void>(async () => ({ receipt: 12 }))

setup({
  types: {} as {
    context: { count: number }
    events: { type: "COUNT"; amount: number }
  },
}).createMachine({
  context: { count: 0 },
  on: {
    COUNT: {
      actions: ({ context, event }) => {
        const amount: number = event.amount

        void amount
        // @ts-expect-error context preserves its field types
        const invalid: string = context.count

        void invalid
      },
    },
    // @ts-expect-error event names cannot widen the event union
    OTHER: {},
  },
})

const notifications = setup({
  types: {} as {
    context: { total: number }
    events:
      | { type: "TRIGGER"; amount: number }
      | { type: "INTERNAL"; amount: number }
    emitted: { type: "changed"; total: number }
  },
})
const emitter = notifications.createMachine({
  context: { total: 0 },
  on: {
    TRIGGER: {
      actions: [
        raise(({ event }) => ({ type: "INTERNAL", amount: event.amount })),
        emit(({ context }) => ({ type: "changed", total: context.total })),
      ],
    },
  },
})

export function checkedOutputs(): void {
  const actor = createActor(emitter)

  actor.on("changed", (event) => {
    const total: number = event.total

    void total
    // @ts-expect-error emitted payload remains numeric
    const invalid: string = event.total

    void invalid
  })
  notifications.createMachine({
    context: { total: 0 },
    on: {
      // @ts-expect-error emitted event payload is mandatory
      TRIGGER: {
        actions: emit({ type: "changed" }),
      },
    },
  })
  notifications.createMachine({
    context: { total: 0 },
    on: {
      // @ts-expect-error raised event payload is mandatory
      TRIGGER: {
        actions: raise({ type: "INTERNAL" }),
      },
    },
  })
}

const services = setup({
  types: {} as { context: { receipt: string }; events: { type: "LOAD" } },
  actors: {
    load: fromPromise<{ receipt: string }, { id: number }>(
      async ({ input }) => ({ receipt: String(input.id) }),
    ),
  },
})
const loaded = services.createMachine({
  context: { receipt: "" },
  initial: "loading",
  states: {
    loading: {
      invoke: {
        src: "load",
        input: { id: 42 },
        onDone: {
          target: "ready",
          actions: assign(({ event }) => ({ receipt: event.output.receipt })),
        },
      },
    },
    ready: {},
  },
})

export function checkedServiceInputs(): void {
  services.createMachine({
    initial: "loading",
    states: {
      loading: {
        // @ts-expect-error named promise service requires its input
        invoke: { src: "load" },
      },
    },
  })
  services.createMachine({
    initial: "loading",
    states: {
      loading: {
        // @ts-expect-error named service input payload is checked
        invoke: { src: "load", input: { id: "wrong" } },
      },
    },
  })
  services.createMachine({
    initial: "loading",
    states: {
      loading: {
        // @ts-expect-error unknown named implementation cannot bypass registration
        invoke: { src: "missing", input: { id: 42 } },
      },
    },
  })
  loaded.provide({
    // @ts-expect-error provider replacement must retain the output contract
    actors: { load: fromPromise<number, { id: number }>(async () => 1) },
  })
}

const decodeRestoredForm = (
  value: unknown,
): { title: string; revision: number } => {
  if (
    typeof value !== "object" ||
    value === null ||
    !("title" in value) ||
    typeof value.title !== "string" ||
    !("revision" in value) ||
    typeof value.revision !== "number"
  )
    throw new TypeError("invalid form context")

  return { title: value.title, revision: value.revision }
}

export function checkedRestore(snapshot: unknown): void {
  const restored = restoreActor(form, {
    snapshot,
    restore: { context: decodeRestoredForm },
  })

  restored.send({ type: "EDIT", title: "restored" })
  // @ts-expect-error restoring must not widen the machine event union
  restored.send({ type: "SAVE" })
  // @ts-expect-error execution checkpoints need an application context decoder
  createActor(form, { snapshot })
  restoreActor(form, {
    // @ts-expect-error input factories and restore snapshots cannot be mixed
    input: { title: "wrong lifecycle" },
    snapshot,
    restore: { context: decodeRestoredForm },
  })
  restoreActor(form, {
    snapshot,
    // @ts-expect-error decoder output must match the machine context, not widen it
    restore: { context: () => ({ title: 42, revision: 1 }) },
  })
}

const grouped = setup({
  types: {} as {
    context: { count: number }
    events: { type: "A" | "B"; value: number }
    emitted: { type: "ready" | "failed"; reason: string }
  },
}).createMachine({
  context: { count: 0 },
  on: {
    A: {
      actions: ({ event }) => {
        const payload: number = event.value

        void payload
        // @ts-expect-error grouped discriminants retain required payloads
        const invalid: string = event.value

        void invalid
      },
    },
  },
})

export function checkedGroupedEventContracts(): void {
  const actor = createActor(grouped)

  actor.on("ready", (event) => {
    const reason: string = event.reason

    void reason
    // @ts-expect-error emitted payload remains required
    const invalid: number = event.reason

    void invalid
  })
}

const inlineCallback = fromCallback<never, { token: string }>(
  ({ input, signal }) => {
    const token: string = input.token
    const aborted: boolean = signal.aborted

    void token
    void aborted
  },
)

const inlinePromise = fromPromise<{ receipt: string }, { id: number }>(
  async ({ input }) => ({ receipt: String(input.id) }),
)
const inlineChild = form
const inlineServices = setup({
  types: {} as {
    context: { id: number }
    events: { type: "LOAD"; extra: string }
  },
}).createMachine<
  typeof inlinePromise | typeof inlineChild | typeof inlineCallback
>({
  context: { id: 4 },
  initial: "loading",
  states: {
    loading: {
      invoke: [
        {
          src: inlinePromise,
          input: ({ context, event }) => {
            const extra: string | undefined =
              event.type === "LOAD" ? event.extra : undefined
            const id: number = context.id

            void extra

            return { id }
          },
        },
        {
          src: inlineChild,
          input: ({ context }) => ({ title: String(context.id) }),
        },
        {
          src: inlineCallback,
          input: ({ context }) => ({ token: String(context.id) }),
        },
      ],
    },
  },
})

export function checkedInlineServiceInputs(): void {
  const noInput = fromPromise(() => "ready")
  const noInputCallback = fromCallback(() => {})

  const typed = setup({
    types: {} as { context: { id: number }; events: { type: "LOAD" } },
  })

  typed.createMachine({
    context: { id: 0 },
    initial: "loading",
    states: { loading: { invoke: { src: noInput, input: undefined } } },
  })
  typed.createMachine({
    context: { id: 0 },
    initial: "loading",
    states: { loading: { invoke: { src: noInputCallback } } },
  })
  typed.createMachine({
    context: { id: 0 },
    initial: "loading",
    states: {
      loading: {
        // @ts-expect-error a zero-argument promise service rejects payloads
        invoke: { src: noInput, input: { id: 1 } },
      },
    },
  })
  typed.createMachine({
    context: { id: 0 },
    initial: "loading",
    states: {
      loading: {
        // @ts-expect-error a zero-argument callback service rejects payloads
        invoke: { src: noInputCallback, input: { id: 1 } },
      },
    },
  })

  createActor(inlineServices)
  setup({
    types: {} as {
      context: { id: number }
      events: { type: "LOAD" }
    },
  }).createMachine({
    initial: "loading",
    states: {
      loading: {
        // @ts-expect-error inline promise input is required
        invoke: { src: inlinePromise },
      },
    },
  })
  setup({
    types: {} as {
      context: { id: number }
      events: { type: "LOAD" }
    },
  }).createMachine({
    initial: "loading",
    states: {
      loading: {
        // @ts-expect-error inline promise input type is checked
        invoke: { src: inlinePromise, input: { id: "wrong" } },
      },
    },
  })
  createMachine<
    { id: number },
    { type: "LOAD"; id: number },
    unknown,
    unknown,
    EventObject,
    typeof inlinePromise
  >({
    context: { id: 1 },
    on: {
      LOAD: {
        actions: () => {},
      },
    },
    invoke: {
      src: inlinePromise,
      input: ({ context, event }) => ({
        id: context.id + (event.type === "LOAD" ? event.id : 0),
      }),
    },
  })
  setup({
    types: {} as { context: { id: number }; events: { type: "LOAD" } },
  }).createMachine({
    initial: "loading",
    states: {
      loading: {
        // @ts-expect-error inline callback input is required in invocation arrays
        invoke: [
          { src: inlineCallback },
          { src: inlineChild, input: { title: "Draft" } },
        ],
      },
    },
  })
  setup({
    types: {} as { context: { id: number }; events: { type: "LOAD" } },
  }).createMachine({
    initial: "loading",
    states: {
      loading: {
        // @ts-expect-error inline child input must match its machine in arrays
        invoke: [
          { src: inlineCallback, input: { token: "token" } },
          { src: inlineChild, input: { title: 42 } },
        ],
      },
    },
  })
  createMachine<{ id: number }, { type: "LOAD"; id: number }>({
    context: { id: 1 },
    // @ts-expect-error explicit Context requires the sixth Src generic
    invoke: { src: inlinePromise, input: { id: 1 } },
  })
  createMachine<
    { id: number },
    { type: "LOAD"; id: number },
    unknown,
    unknown,
    EventObject,
    typeof inlineCallback | typeof inlineChild
  >({
    context: { id: 2 },
    invoke: [
      {
        src: inlineCallback,
        input: ({ context }) => ({ token: String(context.id) }),
      },
      {
        src: inlineChild,
        input: ({ context, event }) => {
          const eventId: number = event.type === "LOAD" ? event.id : 0
          const contextId: number = context.id

          return { title: String(eventId + contextId) }
        },
      },
    ],
  })
  createMachine<{ id: number }, { type: "LOAD"; id: number }>({
    context: { id: 2 },
    invoke: [
      // @ts-expect-error raw inline callback input is required
      { src: inlineCallback },
      // @ts-expect-error raw inline child input is checked
      { src: inlineChild, input: { title: 42 } },
    ],
  })
  const inferredRaw = createMachine({
    invoke: { src: inlinePromise, input: { id: 5 } },
  })

  void inferredRaw
  createMachine({
    // @ts-expect-error inferred raw inline input is required
    invoke: { src: inlinePromise },
  })
}

export function checkedCorrelatedInlineInputs(): void {
  const needsCredential = fromPromise<
    { receipt: string },
    { id: number; credential: string }
  >(async ({ input }) => ({ receipt: String(input.id) }))
  const author = setup({
    types: {} as { context: { id: number }; events: { type: "LOAD" } },
  })

  author.createMachine<typeof inlinePromise | typeof needsCredential>({
    context: { id: 0 },
    type: "parallel",
    states: {
      left: {
        invoke: {
          src: inlinePromise,
          input: ({ context }) => ({ id: context.id }),
        },
      },
      right: {
        invoke: {
          src: needsCredential,
          input: ({ context }) => ({ id: context.id, credential: "key" }),
        },
      },
    },
  })
  author.createMachine<typeof inlinePromise | typeof needsCredential>({
    context: { id: 0 },
    type: "parallel",
    states: {
      left: { invoke: { src: inlinePromise, input: { id: 1 } } },
      right: {
        // @ts-expect-error a source union cannot borrow another member's input
        invoke: { src: needsCredential, input: { id: 1 } },
      },
    },
  })
  createMachine({
    // @ts-expect-error inferred raw input fields retain their types
    invoke: { src: inlinePromise, input: { id: "wrong" } },
  })
  loaded.provide({
    // @ts-expect-error a replacement cannot require stronger invocation input
    actors: { load: needsCredential },
  })
}

export function checkedContextOnlyNoInputServices(): void {
  createMachine<{ count: number }>({
    context: { count: 0 },
    invoke: { src: fromCallback<never, void>(() => () => {}) },
  })
  createMachine<{ count: number }>({
    context: { count: 0 },
    invoke: { src: fromPromise(async () => 42) },
  })
}

export function checkedPurePlanning(): void {
  const machine = setup({
    types: {} as {
      context: { total: number }
      events: { type: "ADD"; amount: number } | { type: "RESET" }
    },
  }).createMachine({
    context: { total: 0 },
    initial: "ready",
    states: { ready: {} },
  })
  const [initial] = initialTransition(machine)
  const [next] = transition(machine, initial, { type: "ADD", amount: 2 })

  transition(machine, next, { type: "RESET" })
  // @ts-expect-error required event payload cannot be omitted
  transition(machine, initial, { type: "ADD" })
  // @ts-expect-error event payload retains its numeric type
  transition(machine, initial, { type: "ADD", amount: "2" })
  // @ts-expect-error unknown event types are rejected
  transition(machine, initial, { type: "UNKNOWN" })
}
