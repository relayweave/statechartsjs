import { QueryClient } from "@tanstack/query-core"
import { createActor, waitFor } from "@relayweave/statecharts"
import { fromMutation } from "@relayweave/statecharts-query"
import { afterEach, expect, test, vi } from "vitest"
import {
  createOrderScreen,
  createOrderWatcher,
  createRenameMachine,
  orderKey,
} from "./tanstack-query"
import type { Order, OrderApi } from "./tanstack-query"

const clients: QueryClient[] = []

/** One QueryClient per test, as an application creates one at its root. */
function newClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  })

  clients.push(client)

  return client
}

afterEach(() => {
  for (const client of clients.splice(0)) client.clear()
})

type Deferred<T> = {
  resolve(value: T): void
  reject(error: unknown): void
}

/** An API whose responses the test settles by hand. */
function controlledApi() {
  const loads: (Deferred<Order> & { signal: AbortSignal })[] = []
  const renames: (Deferred<Order> & { id: string; title: string })[] = []
  const api: OrderApi = {
    loadOrder(_id, signal) {
      const request = Promise.withResolvers<Order>()

      loads.push({ signal, resolve: request.resolve, reject: request.reject })

      return request.promise
    },
    rename(id, title) {
      const request = Promise.withResolvers<Order>()

      renames.push({
        id,
        title,
        resolve: request.resolve,
        reject: request.reject,
      })

      return request.promise
    },
  }

  return { api, loads, renames }
}

/** Drains promise continuations that are already queued; no timers involved. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve()
}

const order: Order = { id: "o1", title: "First" }

test("fromQuery loads through the client and reuses fresh cache entries", async () => {
  const client = newClient()
  const { api, loads } = controlledApi()
  const actor = createActor(createOrderScreen(client, api, "o1")).start()

  expect(loads).toHaveLength(1)
  loads[0]?.resolve(order)
  await waitFor(actor, (snapshot) => snapshot.matches("ready"))
  expect(actor.getSnapshot().context.order).toEqual(order)
  expect(client.getQueryData(orderKey("o1"))).toEqual(order)

  // staleTime is 60 seconds, so the cache answers and the API is not called again.
  actor.send({ type: "RELOAD" })
  await waitFor(actor, (snapshot) => snapshot.matches("ready"))
  expect(loads).toHaveLength(1)
  actor.stop()
})

test("fromQuery reports query failures through onError", async () => {
  const client = newClient()
  const { api, loads } = controlledApi()
  const actor = createActor(createOrderScreen(client, api, "o1")).start()

  loads[0]?.reject(new Error("order service down"))
  await waitFor(actor, (snapshot) => snapshot.matches("failed"))
  expect(actor.getSnapshot().context.error).toBe("order service down")
  actor.stop()
})

test("leaving the state does not cancel a shared query", async () => {
  const client = newClient()
  const { api, loads } = controlledApi()
  const actor = createActor(createOrderScreen(client, api, "o1")).start()

  actor.stop()
  expect(loads[0]?.signal.aborted).toBe(false)

  loads[0]?.resolve(order)
  await client.fetchQuery({ queryKey: orderKey("o1"), staleTime: Infinity })
  expect(client.getQueryData(orderKey("o1"))).toEqual(order)
})

test("fromQueryObserver maps every result, including background refetches", async () => {
  const client = newClient()
  const { api, loads } = controlledApi()
  const actor = createActor(createOrderWatcher(client, api, "o1")).start()

  expect(actor.getSnapshot().context).toEqual({
    order: undefined,
    refreshing: true,
    error: null,
  })

  loads[0]?.resolve(order)
  await waitFor(actor, (snapshot) => snapshot.context.order !== undefined)
  expect(actor.getSnapshot().context.refreshing).toBe(false)

  const refetch = client.invalidateQueries({ queryKey: orderKey("o1") })

  await waitFor(actor, (snapshot) => snapshot.context.refreshing)
  // Cached data stays available while the refetch runs.
  expect(actor.getSnapshot().context.order).toEqual(order)

  loads[1]?.resolve({ id: "o1", title: "Second" })
  await refetch
  await waitFor(actor, (snapshot) => snapshot.context.order?.title === "Second")
  actor.stop()
})

test("leaving the observing state detaches only this actor's observer", async () => {
  const client = newClient()
  const { api, loads } = controlledApi()
  const first = createActor(createOrderWatcher(client, api, "o1")).start()
  const second = createActor(createOrderWatcher(client, api, "o1")).start()
  const query = client.getQueryCache().find({ queryKey: orderKey("o1") })

  // Both machines share one cache entry and one request.
  expect(loads).toHaveLength(1)
  expect(query?.getObserversCount()).toBe(2)

  first.send({ type: "CLOSE" })
  expect(query?.getObserversCount()).toBe(1)
  expect(loads[0]?.signal.aborted).toBe(false)

  loads[0]?.resolve(order)
  await waitFor(second, (snapshot) => snapshot.context.order !== undefined)
  expect(client.getQueryData(orderKey("o1"))).toEqual(order)
  expect(first.getSnapshot().context.order).toBeUndefined()
  first.stop()
  second.stop()
})

test("the last observer leaving hands the fetch back to Query's own policy", () => {
  const client = newClient()
  const { api, loads } = controlledApi()
  const actor = createActor(createOrderWatcher(client, api, "o1")).start()

  actor.send({ type: "CLOSE" })

  // This query function reads `signal`, so Query cancels an unobserved fetch.
  expect(loads[0]?.signal.aborted).toBe(true)
  actor.stop()
})

test("fromMutation runs one command, then invalidates the query", async () => {
  const client = newClient()
  const { api, renames } = controlledApi()
  const actor = createActor(createRenameMachine(client, api)).start()

  client.setQueryData(orderKey("o1"), order)
  actor.send({ type: "RENAME", id: "o1", title: "Renamed" })
  await settle()
  expect(renames).toHaveLength(1)
  expect(renames[0]).toMatchObject({ id: "o1", title: "Renamed" })

  renames[0]?.resolve({ id: "o1", title: "Renamed" })
  await waitFor(actor, (snapshot) => snapshot.context.order !== null)

  expect(actor.getSnapshot().value).toBe("idle")
  expect(actor.getSnapshot().context.order).toEqual({
    id: "o1",
    title: "Renamed",
  })
  expect(client.getQueryState(orderKey("o1"))?.isInvalidated).toBe(true)
  actor.stop()
})

test("a failed mutation follows onError", async () => {
  const client = newClient()
  const { api, renames } = controlledApi()
  const actor = createActor(createRenameMachine(client, api)).start()

  actor.send({ type: "RENAME", id: "o1", title: "Renamed" })
  await settle()
  renames[0]?.reject(new Error("title taken"))
  await waitFor(actor, (snapshot) => snapshot.context.error !== null)

  expect(actor.getSnapshot().context.error).toBe("title taken")
  expect(actor.getSnapshot().context.order).toBeNull()
  actor.stop()
})

test("an invalidation failure is a warning, not a failed command", async () => {
  const client = newClient()
  const { api, renames } = controlledApi()
  const actor = createActor(createRenameMachine(client, api)).start()

  vi.spyOn(client, "invalidateQueries").mockRejectedValue(new Error("offline"))
  actor.send({ type: "RENAME", id: "o1", title: "Renamed" })
  await settle()
  renames[0]?.resolve({ id: "o1", title: "Renamed" })
  await waitFor(actor, (snapshot) => snapshot.context.warning !== null)

  expect(actor.getSnapshot().context.warning).toBe("offline")
  expect(actor.getSnapshot().context.error).toBeNull()
  await waitFor(actor, (snapshot) => snapshot.context.order !== null)
  expect(actor.getSnapshot().context.order?.title).toBe("Renamed")
  actor.stop()
})

test("cancelling detaches the machine but does not undo the mutation", async () => {
  const client = newClient()
  const { api, renames } = controlledApi()
  const actor = createActor(createRenameMachine(client, api)).start()

  actor.send({ type: "RENAME", id: "o1", title: "Renamed" })
  actor.send({ type: "CANCEL" })
  expect(actor.getSnapshot().value).toBe("idle")

  // The command still reaches the API. Resolving it later changes nothing here.
  await settle()
  expect(renames).toHaveLength(1)
  renames[0]?.resolve({ id: "o1", title: "Renamed" })
  await settle()
  expect(actor.getSnapshot().context.order).toBeNull()
  actor.stop()
})

test("invalidate requires an onInvalidationError mapper", () => {
  const client = newClient()

  // @ts-expect-error a failing invalidation needs an event to become
  fromMutation(client, {
    mutation: { mutationFn: async () => 1 },
    invalidate: () => undefined,
  })
  expect(client).toBeDefined()
})
