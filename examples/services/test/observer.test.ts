import { QueryClient } from "@tanstack/query-core"
import { assign, createActor, setup } from "@relayweave/statecharts"
import { expect, it } from "vitest"
import { fromMutation, fromQueryObserver } from "@relayweave/statecharts-query"

type Update = {
  type: "UPDATE"
  data: string | undefined
  fetching: string
  error: string | null
}
type Event = Update | { type: "CLOSE" }

it("one exiting machine detaches only its QueryObserver while the second receives shared data", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  })
  const request = Promise.withResolvers<string>()
  let fetches = 0
  let aborts = 0
  const options = {
    queryKey: ["shared-resource"] as const,
    queryFn: ({ signal }: { signal: AbortSignal }) => {
      fetches++
      signal.addEventListener("abort", () => {
        aborts++
      })

      return request.promise
    },
    retry: false as const,
  }
  const resource = fromQueryObserver(client, options, (result): Update => ({
    type: "UPDATE",
    data: result.data,
    fetching: result.fetchStatus,
    error: result.error?.message ?? null,
  }))
  const machine = setup({
    types: {} as {
      context: {
        data: string | undefined
        fetching: string
        error: string | null
      }
      events: Event
    },
    actors: { resource },
  }).createMachine({
    context: { data: undefined, fetching: "idle", error: null },
    initial: "open",
    states: {
      open: {
        invoke: { src: "resource" },
        on: {
          UPDATE: {
            actions: assign(({ event }) => ({
              data: event.data,
              fetching: event.fetching,
              error: event.error,
            })),
          },
          CLOSE: "closed",
        },
      },
      closed: {},
    },
  })
  const first = createActor(machine).start()
  const second = createActor(machine).start()

  try {
    expect(fetches).toBe(1)
    expect(
      client
        .getQueryCache()
        .find({ queryKey: options.queryKey })
        ?.getObserversCount(),
    ).toBe(2)
    first.send({ type: "CLOSE" })
    expect(
      client
        .getQueryCache()
        .find({ queryKey: options.queryKey })
        ?.getObserversCount(),
    ).toBe(1)
    expect(aborts).toBe(0)
    request.resolve("shared receipt")
    await client.fetchQuery(options)
    expect(second.getSnapshot().context.data).toBe("shared receipt")
    expect(first.getSnapshot().context.data).toBeUndefined()
    expect(client.getQueryData(options.queryKey)).toBe("shared receipt")
    expect(fetches).toBe(1)
  } finally {
    first.stop()
    second.stop()
    client.clear()
  }
})

it("cleans an observer if synchronous cached-result mapping fails during actor setup", () => {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  })

  client.setQueryData(["cached"], "cached data")
  const resource = fromQueryObserver(
    client,
    {
      queryKey: ["cached"],
      queryFn: async () => "unused",
      staleTime: Infinity,
    },
    () => {
      throw new Error("mapping failed")
    },
  )
  const machine = setup({ actors: { resource } }).createMachine({
    initial: "open",
    states: {
      open: { invoke: { src: "resource", onError: "failed" } },
      failed: {},
    },
  })
  const actor = createActor(machine).start()

  try {
    expect(actor.getSnapshot().matches("failed")).toBe(true)
    expect(
      client
        .getQueryCache()
        .find({ queryKey: ["cached"] })
        ?.getObserversCount(),
    ).toBe(0)
  } finally {
    actor.stop()
    client.clear()
  }
})

it("routes a post-setup QueryObserver mapper failure through the real actor onError lifecycle", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  })

  client.setQueryData(["late-mapping"], "good data")
  const mapperError = new Error("late mapping failed")
  const resource = fromQueryObserver(
    client,
    {
      queryKey: ["late-mapping"] as const,
      queryFn: async () => "unused",
      staleTime: Infinity,
    },
    (result) => {
      if (result.data === "bad data") throw mapperError

      return { type: "UPDATE", data: result.data }
    },
  )
  const machine = setup({ actors: { resource } }).createMachine({
    initial: "open",
    states: {
      open: { invoke: { src: "resource", onError: "failed" } },
      failed: {},
    },
  })
  const actor = createActor(machine)
  const failure = Promise.withResolvers<void>()
  const subscription = actor.subscribe((snapshot) => {
    if (snapshot.matches("failed")) failure.resolve(undefined)
  })

  try {
    actor.start()
    expect(
      client
        .getQueryCache()
        .find({ queryKey: ["late-mapping"] })
        ?.getObserversCount(),
    ).toBe(1)
    client.setQueryData(["late-mapping"], "bad data")
    await failure.promise

    expect(actor.getSnapshot().matches("failed")).toBe(true)
    expect(
      client
        .getQueryCache()
        .find({ queryKey: ["late-mapping"] })
        ?.getObserversCount(),
    ).toBe(0)
  } finally {
    subscription.unsubscribe()
    actor.stop()
    client.clear()
  }
})

it("detaches and reacquires exactly one observer across invocation reentry", () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  })

  client.setQueryData(["reentered"], "initial")
  type ReentryEvent =
    | { readonly type: "REENTER" }
    | { readonly type: "UPDATE"; readonly data: string | undefined }
  const resource = fromQueryObserver(
    client,
    {
      queryKey: ["reentered"] as const,
      queryFn: async () => "unused",
      staleTime: Infinity,
    },
    (result): ReentryEvent => ({ type: "UPDATE", data: result.data }),
  )
  const machine = setup({
    types: {} as {
      context: { updates: number }
      events: ReentryEvent
    },
    actors: { resource },
  }).createMachine({
    context: { updates: 0 },
    initial: "open",
    states: {
      open: {
        invoke: { src: "resource" },
        on: {
          REENTER: { target: "open", reenter: true },
          UPDATE: {
            actions: assign(({ context }) => ({
              updates: context.updates + 1,
            })),
          },
        },
      },
    },
  })
  const actor = createActor(machine).start()

  try {
    const getObservers = (): number =>
      client
        .getQueryCache()
        .find({ queryKey: ["reentered"] })
        ?.getObserversCount() ?? 0

    expect(getObservers()).toBe(1)

    actor.send({ type: "REENTER" })

    expect(getObservers()).toBe(1)
    const updatesBefore = actor.getSnapshot().context.updates

    client.setQueryData(["reentered"], "latest")
    expect(actor.getSnapshot().context.updates).toBe(updatesBefore + 1)
    actor.stop()
    expect(getObservers()).toBe(0)
    client.setQueryData(["reentered"], "after stop")
    expect(actor.getSnapshot().context.updates).toBe(updatesBefore + 1)
  } finally {
    actor.stop()
    client.clear()
  }
})

it("keeps an aborted write running through commit and post-commit invalidation", async () => {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  })
  const command = Promise.withResolvers<string>()
  const invalidated = Promise.withResolvers<void>()
  let writes = 0
  let invalidations = 0
  let observerUpdates = 0
  const save = fromMutation(client, {
    mutation: {
      mutationKey: ["commit-after-exit"],
      mutationFn: async () => {
        const receipt = await command.promise

        writes += 1

        return receipt
      },
    },
    mapResult: () => {
      observerUpdates += 1

      return undefined
    },
    invalidate: async () => {
      invalidations += 1
      invalidated.resolve(undefined)
    },
    onInvalidationError: (error) => ({
      type: "INVALIDATION_FAILED",
      error,
    }),
  })
  const machine = setup({
    types: {} as {
      events: { type: "STOP" } | { type: "INVALIDATION_FAILED"; error: unknown }
    },
    actors: { save },
  }).createMachine({
    initial: "saving",
    states: {
      saving: {
        invoke: { src: "save", onDone: "done" },
        on: { STOP: "closed" },
      },
      closed: {},
      done: { type: "final" },
    },
  })
  const actor = createActor(machine).start()

  try {
    actor.send({ type: "STOP" })
    const updatesAtExit = observerUpdates

    command.resolve("committed")
    await invalidated.promise

    expect(actor.getSnapshot().matches("closed")).toBe(true)
    expect(writes).toBe(1)
    expect(invalidations).toBe(1)
    expect(observerUpdates).toBe(updatesAtExit)
    expect(client.getMutationCache().getAll()[0]?.state.status).toBe("success")
  } finally {
    actor.stop()
    client.clear()
  }
})

it("routes a post-setup MutationObserver mapper failure through invocation onError", async () => {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  })
  const command = Promise.withResolvers<string>()
  const completed = Promise.withResolvers<void>()
  const failure = Promise.withResolvers<void>()
  const mapperError = new Error("mutation mapping failed")
  let mapperCalls = 0
  const save = fromMutation<string, Error, void>(client, {
    mutation: {
      mutationFn: () => command.promise,
    },
    mapResult: () => {
      mapperCalls += 1

      throw mapperError
    },
  })
  const machine = setup({ actors: { save } }).createMachine({
    initial: "saving",
    states: {
      saving: { invoke: { src: "save", onError: "failed" } },
      failed: {},
    },
  })
  const actor = createActor(machine)
  const subscription = actor.subscribe((snapshot) => {
    if (snapshot.matches("failed")) failure.resolve(undefined)
  })
  const unsubscribeMutation = client.getMutationCache().subscribe(() => {
    if (client.getMutationCache().getAll()[0]?.state.status === "success") {
      completed.resolve(undefined)
    }
  })

  try {
    actor.start()
    await failure.promise
    expect(actor.getSnapshot().matches("failed")).toBe(true)

    command.resolve("committed despite the mapper failure")
    await completed.promise
    expect(mapperCalls).toBe(1)
    expect(client.getMutationCache().getAll()[0]?.state.status).toBe("success")
  } finally {
    unsubscribeMutation()
    subscription.unsubscribe()
    actor.stop()
    client.clear()
  }
})
