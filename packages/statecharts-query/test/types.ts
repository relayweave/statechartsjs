import type { ActorLogic } from "@relayweave/statecharts"
import type { QueryClient } from "@tanstack/query-core"
import { fromMutation, fromQuery, fromQueryObserver } from "../src/index.js"

const mutationFn = async (variables: { id: string }) => variables.id

export function checkedMutationContracts(client: QueryClient): void {
  fromMutation(client, {
    mutation: { mutationFn },
    invalidate: (_client, data, variables) => {
      const id: string = variables.id
      const result: string = data

      void id
      void result
    },
    onInvalidationError: (error) => ({ type: "INVALIDATION_FAILED", error }),
  })

  // @ts-expect-error invalidation requires an explicit error-event mapper
  fromMutation(client, {
    mutation: { mutationFn },
    invalidate: () => undefined,
  })
  fromMutation<
    string,
    Error,
    { id: string },
    unknown,
    never,
    { type: "INVALIDATION_FAILED"; error: unknown }
  >(client, {
    mutation: { mutationFn },
    // @ts-expect-error invalidation retains the mutation variable contract
    invalidate: (_client, _data, variables: { id: number }) => {
      void variables
    },
    onInvalidationError: (error) =>
      ({ type: "INVALIDATION_FAILED", error }) as const,
  })
}

/** A client from another copy of query-core is a different class with the same members. */
class ForeignClient {
  readonly #brand = "another copy"
  fetchQuery(_options: { readonly queryKey: readonly unknown[] }) {
    return Promise.resolve(this.#brand)
  }
  getQueryCache() {
    return {}
  }
  getMutationCache() {
    return {}
  }
  defaultQueryOptions(options: object) {
    return options
  }
  defaultMutationOptions(options: object) {
    return options
  }
  invalidateQueries(_filters: { readonly queryKey: readonly unknown[] }) {
    return Promise.resolve()
  }
}

export function checkedClientsFromOtherCopies(client: ForeignClient): void {
  // @ts-expect-error the nominal class is not assignable to a different copy's class
  const nominalOnly: QueryClient = client

  fromQuery(client, { queryKey: ["a"], queryFn: async () => 1 })
  fromQueryObserver(
    client,
    { queryKey: ["a"], queryFn: async () => 1 },
    () => undefined,
  )
  fromMutation(client, {
    mutation: { mutationFn },
    // The callback receives the application's own client type.
    invalidate: (appClient) => appClient.invalidateQueries({ queryKey: ["a"] }),
    onInvalidationError: (error) => ({ type: "INVALIDATION_FAILED", error }),
  })
  // @ts-expect-error a value without the client members is rejected
  fromQuery({}, { queryKey: ["a"], queryFn: async () => 1 })
  void nominalOnly
}

export function checkedExplicitMutationGenerics(
  foreign: ForeignClient,
  own: QueryClient,
): void {
  interface ApiError {
    readonly code: string
  }

  // Explicit type arguments never require this copy's nominal class.
  const fromForeign = fromMutation<number, ApiError, { id: string }>(foreign, {
    mutation: { mutationFn: async ({ id }) => id.length },
  })
  const typed: ActorLogic<number, { id: string }, never, ApiError> = fromForeign
  const withClient = fromMutation<
    number,
    ApiError,
    { id: string },
    unknown,
    never,
    { type: "INVALIDATION_FAILED"; error: unknown },
    ForeignClient
  >(foreign, {
    mutation: { mutationFn: async ({ id }) => id.length },
    invalidate: (appClient) => appClient.invalidateQueries({ queryKey: ["a"] }),
    onInvalidationError: (error) =>
      ({ type: "INVALIDATION_FAILED", error }) as const,
  })
  // This copy's own client keeps its full type under explicit type arguments.
  const fromOwn = fromMutation<
    number,
    ApiError,
    { id: string },
    unknown,
    never,
    { type: "INVALIDATION_FAILED"; error: unknown }
  >(own, {
    mutation: { mutationFn: async ({ id }) => id.length },
    invalidate: (appClient) => appClient.invalidateQueries({ queryKey: ["a"] }),
    onInvalidationError: (error) =>
      ({ type: "INVALIDATION_FAILED", error }) as const,
  })

  void typed
  void withClient
  void fromOwn
}
