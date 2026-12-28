import { assign, payload, setup } from "@relayweave/statecharts"
import type { ActorLogic } from "@relayweave/statecharts"
import type { QueryClient } from "@tanstack/query-core"
import { fromMutation, fromQuery, fromQueryObserver } from "../src/index.js"

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false
type Assert<T extends true> = T

export function checkedQueryAdapterTypes(client: QueryClient): void {
  const oneShot = fromQuery(client, {
    queryKey: ["order", "order-1"] as const,
    queryFn: ({ queryKey, signal }) => {
      const category: "order" = queryKey[0]
      const id: "order-1" = queryKey[1]

      signal.throwIfAborted()
      void category
      void id

      return Promise.resolve({ id: "order-1", total: 42 })
    },
  })
  const typedOneShot: ActorLogic<{ id: string; total: number }, void> = oneShot
  const queryKind: "promise" = oneShot.logicType
  // @ts-expect-error one-shot queries are promise actors
  const wrongQueryKind: "callback" = oneShot.logicType

  // @ts-expect-error one-shot query input remains void
  oneShot.run({ id: "unexpected" }, new AbortController().signal, () => {})

  const observer = fromQueryObserver(
    client,
    {
      queryKey: ["order", "order-1"] as const,
      queryFn: () => ({ id: "order-1", total: 42 }),
      select: (data) => data.total,
    },
    (result) => {
      const selectedData: number | undefined = result.data
      // @ts-expect-error observer mapper sees selected data, not query-function data
      const unselectedData: { id: string; total: number } | undefined =
        result.data

      void selectedData
      void unselectedData

      return result.data === undefined
        ? undefined
        : { type: "TOTAL", value: result.data }
    },
  )
  const typedObserver: ActorLogic<
    void,
    void,
    { type: "TOTAL"; value: number }
  > = observer
  const observerKind: "callback" = observer.logicType
  // @ts-expect-error observers are callback actors
  const wrongObserverKind: "promise" = observer.logicType
  // @ts-expect-error observer event payload is preserved
  const wrongObserverEvent: ActorLogic<
    void,
    void,
    { type: "TOTAL"; value: string }
  > = observer

  const mutation = fromMutation(client, {
    mutation: {
      mutationFn: async (variables: { id: string }) => ({ id: variables.id }),
      onMutate: async (variables) => ({ transactionId: variables.id }),
    },
    mapResult: (result) => {
      const id: string | undefined = result.variables?.id
      const context: { transactionId: string } | undefined = result.context

      void context
      void id

      return result.status === "success"
        ? { type: "MUTATED", id: result.data.id }
        : undefined
    },
    invalidate: async (_queryClient, data, variables) => {
      const id: string = data.id
      const variableId: string = variables.id

      void id
      void variableId
    },
    onInvalidationError: (error) => ({
      type: "INVALIDATION_FAILED",
      error,
    }),
  })

  type MutationEvents =
    | { type: "MUTATED"; id: string }
    | { type: "INVALIDATION_FAILED"; error: unknown }
  const typedMutation: ActorLogic<
    { id: string },
    { id: string },
    MutationEvents
  > = mutation
  const mutationKind: "promise" = mutation.logicType
  // @ts-expect-error mutations are promise actors
  const wrongMutationKind: "callback" = mutation.logicType

  // @ts-expect-error mutation variables are inferred from mutationFn
  mutation.run({ id: 42 }, new AbortController().signal, () => {})
  // @ts-expect-error mutation event type retains the mapper's domain union
  const wrongMutationEvent: ActorLogic<
    { id: string },
    { id: string },
    { type: "MUTATED"; id: string }
  > = mutation

  // @ts-expect-error invalidation requires a typed error-event mapper
  fromMutation(client, {
    mutation: { mutationFn: async () => "saved" },
    invalidate: () => undefined,
  })

  type OneShotOutput = Assert<
    Equal<Parameters<typeof typedOneShot.run>[0], void>
  >
  const outputType: OneShotOutput = true

  void typedObserver
  void queryKind
  void wrongQueryKind
  void observerKind
  void wrongObserverKind
  void mutationKind
  void wrongMutationKind
  void wrongObserverEvent
  void typedMutation
  void wrongMutationEvent
  void outputType
}

export function checkedSilentMapperContracts(client: QueryClient): void {
  const observer = fromQueryObserver(
    client,
    { queryKey: ["silent"], queryFn: async () => 1 },
    () => undefined,
  )
  const mutation = fromMutation(client, {
    mutation: { mutationFn: async () => 1 },
    mapResult: () => undefined,
  })
  const withInvalidation = fromMutation(client, {
    mutation: { mutationFn: async () => 1 },
    mapResult: () => undefined,
    invalidate: () => undefined,
    onInvalidationError: (error) => ({ type: "INVALIDATION_FAILED", error }),
  })
  const silentObserver: ActorLogic<void, void, never> = observer
  const silentMutation: ActorLogic<number, void, never> = mutation
  const invalidationOnly: ActorLogic<
    number,
    void,
    { type: "INVALIDATION_FAILED"; error: unknown }
  > = withInvalidation

  void silentObserver
  void silentMutation
  void invalidationOnly
}

/** A mutation written inline in `setup({ actors })` keeps its own types. */
export function checkedInlineMutationInSetup(client: QueryClient): void {
  type Order = { id: string; title: string }

  const machine = setup<{
    context: { order: Order | null; warning: string }
  }>()({
    events: {
      RENAME: payload<{ id: string; title: string }>(),
      INVALIDATION_FAILED: payload<{ message: string }>(),
    },
    actors: {
      rename: fromMutation(client, {
        mutation: {
          mutationFn: async (command: { id: string; title: string }) =>
            command as Order,
        },
        invalidate: () => undefined,
        onInvalidationError: () => ({
          type: "INVALIDATION_FAILED" as const,
          message: "stale",
        }),
      }),
    },
  }).createMachine({
    context: { order: null, warning: "" },
    initial: "idle",
    on: {
      INVALIDATION_FAILED: {
        actions: assign(({ event }) => ({ warning: event.message })),
      },
    },
    states: {
      idle: { on: { RENAME: "renaming" } },
      renaming: {
        invoke: {
          src: "rename",
          input: { id: "order-1", title: "Renamed" },
          onDone: {
            target: "idle",
            actions: assign(({ event }) => ({ order: event.output })),
          },
        },
      },
    },
  })

  setup<{ context: Record<string, never> }>()({
    events: { RENAME: payload<{ id: string }>() },
    actors: {
      rename: fromMutation(client, {
        mutation: { mutationFn: async (command: { id: string }) => command.id },
      }),
    },
  }).createMachine({
    initial: "renaming",
    states: {
      renaming: {
        // @ts-expect-error inline mutation input is inferred from mutationFn
        invoke: {
          src: "rename",
          input: { id: 42 },
        },
      },
    },
  })

  void machine
}

class ApiError extends Error {
  readonly status = 500
}

/** `TError` of the factories reaches `event.error` in `onError`. */
export function checkedErrorTypes(client: QueryClient): void {
  const machine = setup<{ context: { status: number } }>()({
    actors: {
      load: fromQuery<string, ApiError>(client, {
        queryKey: ["typed-error"],
        queryFn: async () => "data",
      }),
      untyped: fromQuery(client, {
        queryKey: ["untyped-error"],
        queryFn: async () => "data",
      }),
    },
  }).createMachine({
    context: { status: 0 },
    initial: "loading",
    states: {
      loading: {
        invoke: {
          src: "load",
          onError: {
            target: "failed",
            actions: assign(({ event }) => {
              const status: number = event.error.status

              return { status }
            }),
          },
        },
      },
      other: {
        invoke: {
          src: "untyped",
          onError: {
            target: "failed",
            actions: ({ event }) => {
              const error: Error = event.error
              // @ts-expect-error the default error type is not narrowed further
              const status: number = event.error.status

              void error
              void status
            },
          },
        },
      },
      failed: {},
    },
  })

  void machine
}

/** An observer event the machine does not declare is an error that names the event. */
export function checkedUndeclaredObserverEvent(client: QueryClient): void {
  setup<{ context: Record<string, never> }>()({
    events: { KNOWN: payload<{ value: number }>() },
    actors: {
      watch: fromQueryObserver(
        client,
        { queryKey: ["undeclared"], queryFn: async () => 1 },
        () => ({ type: "UNDECLARED" as const }),
      ),
    },
  }).createMachine({
    initial: "watching",
    states: {
      watching: {
        // @ts-expect-error the error asks to declare UNDECLARED in setup({ events })
        invoke: { src: "watch" },
      },
    },
  })
}
