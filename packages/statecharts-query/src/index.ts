import { MutationObserver, QueryObserver } from "@tanstack/query-core"
import type {
  FetchQueryOptions,
  MutationObserverOptions,
  MutationObserverResult,
  QueryClient,
  QueryKey,
  QueryObserverOptions,
  QueryObserverResult,
} from "@tanstack/query-core"
import type { ActorLogic, EventObject } from "@relayweave/statecharts"

/**
 * The members of a TanStack Query v5 `QueryClient` the adapters call. Any
 * `QueryClient` satisfies it, including the one `useQueryClient()` returns from
 * `@tanstack/react-query`, even when that package bundles a different copy of
 * `@tanstack/query-core` than the one this package resolves. Two copies of the
 * class are never assignable to each other, so the adapters check the shape
 * instead of the class.
 */
export type QueryClientLike = {
  readonly fetchQuery: (...args: never[]) => unknown
  readonly getQueryCache: (...args: never[]) => unknown
  readonly getMutationCache: (...args: never[]) => unknown
  readonly defaultQueryOptions: (...args: never[]) => unknown
  readonly defaultMutationOptions: (...args: never[]) => unknown
}

// QueryObserver and MutationObserver are typed against this copy's class, but
// only call the members QueryClientLike names.
function nominal(client: QueryClientLike): QueryClient {
  return client as QueryClient
}

/**
 * Creates a promise service that fetches a query once through `client` and
 * completes with its data, or fails with the query's error. `options` are
 * those of `QueryClient.fetchQuery`. Cache hits, deduplication, retries and
 * stale-time rules belong to Query: a fresh cache entry completes without
 * calling `queryFn`, and leaving the invoking state does not cancel a fetch
 * that is already running. The service is a read-only fetch, so a restored
 * actor restarts it without approval.
 */
export function fromQuery<
  TQueryFnData,
  TError = Error,
  TQueryKey extends QueryKey = QueryKey,
>(
  client: QueryClientLike,
  options: FetchQueryOptions<TQueryFnData, TError, TQueryFnData, TQueryKey>,
): ActorLogic<TQueryFnData, void, never, NoInfer<TError>> & {
  readonly logicType: "promise"
} {
  return {
    logicType: "promise",
    restartSafe: true,
    run: (_input, signal) => {
      // Do not start work for an already-cancelled invocation. Once started,
      // fetchQuery remains Query-owned and is not cancelled when this actor exits.
      signal.throwIfAborted()

      return nominal(client).fetchQuery(options)
    },
  }
}

/**
 * Creates a callback service that holds one `QueryObserver` subscription while
 * the invoking state is active. `mapResult` receives the observer's current
 * result when the service starts and every distinct result after it; return a
 * machine event to send it, or `undefined` to send nothing. If `mapResult`
 * throws, the service fails through the invocation's `onError`. Leaving the
 * state unsubscribes only this observer; Query keeps the cache. The service is
 * read-only, so a restored actor restarts it without approval.
 */
export function fromQueryObserver<
  TQueryFnData,
  TError = Error,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
  const Result extends EventObject | undefined = undefined,
>(
  client: QueryClientLike,
  options: QueryObserverOptions<
    TQueryFnData,
    TError,
    TData,
    TQueryFnData,
    TQueryKey
  >,
  mapResult: (result: QueryObserverResult<TData, TError>) => Result,
): ActorLogic<void, void, NonNullable<Result>, NoInfer<TError>> & {
  readonly logicType: "callback"
} {
  return {
    logicType: "callback",
    restartSafe: true,
    run: (_input, signal, sendBack, sendError) => {
      if (signal.aborted) return

      const observer = new QueryObserver(nominal(client), options)
      let lastResult: QueryObserverResult<TData, TError> | undefined
      let unsubscribe: (() => void) | undefined
      let disposed = false
      const dispose = (): void => {
        if (disposed) return
        disposed = true
        signal.removeEventListener("abort", dispose)
        const stop = unsubscribe

        unsubscribe = undefined

        if (stop) stop()
        else observer.destroy()
      }

      const reportError = (error: unknown): void => {
        dispose()

        if (sendError) sendError(error)
        else throw error
      }

      const publish = (result: QueryObserverResult<TData, TError>): void => {
        if (disposed || signal.aborted || result === lastResult) return
        lastResult = result

        let event: Result

        try {
          event = mapResult(result)
        } catch (error: unknown) {
          reportError(error)

          return
        }

        if (!disposed && event !== undefined) sendBack(event)
      }

      signal.addEventListener("abort", dispose, { once: true })

      try {
        if (signal.aborted) {
          dispose()

          return
        }

        unsubscribe = observer.subscribe(publish)

        // A synchronous observer notification may abort or fail during setup.
        if (disposed) {
          unsubscribe()
          unsubscribe = undefined

          return
        }

        publish(observer.getCurrentResult())

        if (disposed) return

        return dispose
      } catch (error: unknown) {
        dispose()

        throw error
      }
    },
  }
}

/** Options for {@link fromMutation}. `TClient` is the type of the client passed to `invalidate`; by default, only the members {@link QueryClientLike} names. */
export type MutationAdapterOptions<
  TData,
  TError,
  TVariables,
  TContext,
  TMapResult extends EventObject | undefined = EventObject | undefined,
  TInvalidationEvent extends EventObject = EventObject,
  TClient extends QueryClientLike = QueryClientLike,
> = {
  readonly mutation: MutationObserverOptions<
    TData,
    TError,
    TVariables,
    TContext
  >
  /**
   * Optionally turns MutationObserver updates into domain events. It is called
   * for each update after the mutation starts (`pending`, then `success` or
   * `error`); the initial `idle` result is not delivered. Return an event to
   * send it, or `undefined` to send nothing.
   */
  readonly mapResult?: (
    result: MutationObserverResult<TData, TError, TVariables, TContext>,
  ) => TMapResult
} & (
  | {
      readonly invalidate?: undefined
      readonly onInvalidationError?: never
    }
  | {
      /** Runs after commit; rejection is not a mutation failure or rollback. */
      readonly invalidate: (
        client: TClient,
        data: TData,
        variables: TVariables,
      ) => void | PromiseLike<void>
      /** Explicitly maps post-commit invalidation failures into the machine's event domain. */
      readonly onInvalidationError: (error: unknown) => TInvalidationEvent
    }
)

// NoInfer: inside `setup({ actors })` the contextual ActorSource type must not
// compete with the mutation options as an inference source for these types.
type MutationService<
  TData,
  TError,
  TVariables,
  TMapResult extends EventObject | undefined,
  TInvalidationEvent extends EventObject,
> = ActorLogic<
  NoInfer<TData>,
  NoInfer<TVariables>,
  NoInfer<NonNullable<TMapResult> | TInvalidationEvent>,
  NoInfer<TError>
> & {
  readonly logicType: "promise"
}

/**
 * Creates a promise service that runs one mutation through a
 * `MutationObserver`. The invocation's `input` is the mutation's variables and
 * the service completes with the mutation's data; a failure takes the
 * invocation's `onError`. Retries follow `mutation.retry`; the adapter adds
 * none. `invalidate` runs after the mutation commits, and its failure is
 * reported as the event `onInvalidationError` returns, not as a mutation
 * failure. Leaving the state detaches the observer but cannot cancel or roll
 * back a request that is already sent. A restored actor restarts the mutation
 * only when `restore.restartInvocations` approves it.
 */
export function fromMutation<
  TData,
  TError = Error,
  TVariables = void,
  TContext = unknown,
  const TMapResult extends EventObject | undefined = undefined,
  const TInvalidationEvent extends EventObject = never,
>(
  client: QueryClient,
  options: MutationAdapterOptions<
    TData,
    TError,
    TVariables,
    TContext,
    TMapResult,
    TInvalidationEvent,
    QueryClient
  >,
): MutationService<TData, TError, TVariables, TMapResult, TInvalidationEvent>
// A client from another copy of query-core is not a `QueryClient` of this one,
// so it takes this overload. `TClient` is inferred from the client, and with
// explicit type arguments it defaults to the members the adapter needs: name
// it as the seventh argument to call more of the client inside `invalidate`.
export function fromMutation<
  TData,
  TError = Error,
  TVariables = void,
  TContext = unknown,
  const TMapResult extends EventObject | undefined = undefined,
  const TInvalidationEvent extends EventObject = never,
  TClient extends QueryClientLike = QueryClientLike,
>(
  client: TClient,
  options: MutationAdapterOptions<
    TData,
    TError,
    TVariables,
    TContext,
    TMapResult,
    TInvalidationEvent,
    TClient
  >,
): MutationService<TData, TError, TVariables, TMapResult, TInvalidationEvent>
export function fromMutation<
  TData,
  TError,
  TVariables,
  TContext,
  const TMapResult extends EventObject | undefined,
  const TInvalidationEvent extends EventObject,
  TClient extends QueryClientLike,
>(
  client: TClient,
  options: MutationAdapterOptions<
    TData,
    TError,
    TVariables,
    TContext,
    TMapResult,
    TInvalidationEvent,
    TClient
  >,
): MutationService<TData, TError, TVariables, TMapResult, TInvalidationEvent> {
  return {
    logicType: "promise",
    run: async (variables, signal, sendBack, sendError) => {
      signal.throwIfAborted()

      const observer = new MutationObserver(nominal(client), options.mutation)
      let unsubscribe: (() => void) | undefined
      let detached = false
      let mappingFailed = false
      let mappingError: unknown
      const detach = (): void => {
        if (detached) return
        detached = true
        signal.removeEventListener("abort", detach)
        const stop = unsubscribe

        unsubscribe = undefined
        stop?.()
      }

      const publish = (
        result: MutationObserverResult<TData, TError, TVariables, TContext>,
      ): void => {
        if (detached || signal.aborted || mappingFailed) return

        let event: TMapResult | undefined

        try {
          event = options.mapResult?.(result)
        } catch (error: unknown) {
          mappingFailed = true
          mappingError = error
          detach()

          if (sendError) sendError(error)

          return
        }

        if (!detached && event !== undefined) sendBack(event)
      }

      signal.addEventListener("abort", detach, { once: true })

      try {
        signal.throwIfAborted()
        unsubscribe = observer.subscribe(publish)

        // Subscription setup can synchronously abort or report a mapper error.
        if (detached) {
          unsubscribe()
          unsubscribe = undefined
        }

        if (mappingFailed) throw mappingError

        signal.throwIfAborted()
        const data = await observer.mutate(variables)

        if (options.invalidate !== undefined) {
          try {
            await options.invalidate(client, data, variables)
          } catch (error: unknown) {
            sendBack(options.onInvalidationError(error))
          }
        }

        if (mappingFailed && !sendError) throw mappingError

        return data
      } finally {
        detach()
      }
    },
  }
}
