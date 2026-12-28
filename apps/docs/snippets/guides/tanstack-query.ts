//#region api
import type { QueryClient } from "@tanstack/query-core"

export type Order = { id: string; title: string }

export interface OrderApi {
  loadOrder(id: string, signal: AbortSignal): Promise<Order>
  rename(id: string, title: string): Promise<Order>
}

/** Query keys are application-owned; keep them in one place. */
export const orderKey = (id: string) => ["order", id] as const
//#endregion api

//#region one-shot
import { event, setup, assign } from "@relayweave/statecharts"
import { fromQuery } from "@relayweave/statecharts-query"

export function createOrderScreen(
  client: QueryClient,
  api: OrderApi,
  orderId: string,
) {
  return setup<{ context: { order: Order | null; error: string | null } }>()({
    events: { RELOAD: event() },
    actors: {
      loadOrder: fromQuery(client, {
        queryKey: orderKey(orderId),
        queryFn: ({ signal }) => api.loadOrder(orderId, signal),
        staleTime: 60_000,
      }),
    },
  }).createMachine({
    context: { order: null, error: null },
    initial: "loading",
    states: {
      loading: {
        invoke: {
          src: "loadOrder",
          onDone: {
            target: "ready",
            actions: assign(({ event: done }) => ({ order: done.output })),
          },
          onError: {
            target: "failed",
            actions: assign(({ event: failure }) => ({
              error:
                failure.error instanceof Error
                  ? failure.error.message
                  : "Unknown error",
            })),
          },
        },
      },
      ready: { on: { RELOAD: "loading" } },
      failed: { on: { RELOAD: "loading" } },
    },
  })
}
//#endregion one-shot

//#region observer
import { fromQueryObserver } from "@relayweave/statecharts-query"
import { payload } from "@relayweave/statecharts"

export type OrderUpdate = {
  type: "ORDER_UPDATE"
  order: Order | undefined
  refreshing: boolean
  error: string | null
}

export function createOrderWatcher(
  client: QueryClient,
  api: OrderApi,
  orderId: string,
) {
  return setup<{
    context: {
      order: Order | undefined
      refreshing: boolean
      error: string | null
    }
  }>()({
    events: {
      ORDER_UPDATE: payload<Omit<OrderUpdate, "type">>(),
      CLOSE: event(),
    },
    actors: {
      watchOrder: fromQueryObserver(
        client,
        {
          queryKey: orderKey(orderId),
          queryFn: ({ signal }) => api.loadOrder(orderId, signal),
        },
        (result): OrderUpdate => ({
          type: "ORDER_UPDATE",
          order: result.data,
          refreshing: result.fetchStatus === "fetching",
          error: result.error?.message ?? null,
        }),
      ),
    },
  }).createMachine({
    context: { order: undefined, refreshing: false, error: null },
    initial: "watching",
    states: {
      watching: {
        invoke: { src: "watchOrder" },
        on: {
          ORDER_UPDATE: {
            actions: assign(({ event: update }) => ({
              order: update.order,
              refreshing: update.refreshing,
              error: update.error,
            })),
          },
          CLOSE: "closed",
        },
      },
      closed: {},
    },
  })
}
//#endregion observer

//#region mutation
import { fromMutation } from "@relayweave/statecharts-query"

export type RenameInput = { id: string; title: string }

export function createRenameMachine(client: QueryClient, api: OrderApi) {
  return setup<{
    context: {
      pending: RenameInput | null
      order: Order | null
      error: string | null
      warning: string | null
    }
  }>()({
    events: {
      RENAME: payload<RenameInput>(),
      CANCEL: event(),
      INVALIDATION_FAILED: payload<{ message: string }>(),
    },
    actors: {
      rename: fromMutation(client, {
        mutation: {
          mutationFn: (command: RenameInput) =>
            api.rename(command.id, command.title),
          retry: false,
        },
        invalidate: (queryClient, order) =>
          queryClient.invalidateQueries({ queryKey: orderKey(order.id) }),
        onInvalidationError: (error) => ({
          type: "INVALIDATION_FAILED" as const,
          message: error instanceof Error ? error.message : "Unknown error",
        }),
      }),
    },
  }).createMachine({
    context: { pending: null, order: null, error: null, warning: null },
    initial: "idle",
    on: {
      INVALIDATION_FAILED: {
        actions: assign(({ event: failure }) => ({ warning: failure.message })),
      },
    },
    states: {
      idle: {
        on: {
          RENAME: {
            target: "renaming",
            actions: assign(({ event: command }) => ({
              pending: { id: command.id, title: command.title },
              error: null,
              warning: null,
            })),
          },
        },
      },
      renaming: {
        invoke: {
          src: "rename",
          input: ({ context }) => {
            if (!context.pending) throw new Error("renaming requires a command")

            return context.pending
          },
          onDone: {
            target: "idle",
            actions: assign(({ event: done }) => ({ order: done.output })),
          },
          onError: {
            target: "idle",
            actions: assign(({ event: failure }) => ({
              error:
                failure.error instanceof Error
                  ? failure.error.message
                  : "Unknown error",
            })),
          },
        },
        on: { CANCEL: "idle" },
      },
    },
  })
}
//#endregion mutation
