import { QueryClient } from "@tanstack/query-core"
import type { QueryObserverResult } from "@tanstack/query-core"
import {
  createActor,
  createMachine,
  restoreActor,
} from "@relayweave/statecharts"
import { describe, expect, it } from "vitest"
import { fromMutation, fromQuery, fromQueryObserver } from "../src/index.js"

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })

  return { promise, resolve, reject }
}

function newClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
}

const noEvent = (): void => undefined

function machineWith(src: unknown) {
  return createMachine({
    id: "restore-probe",
    version: "1",
    context: {},
    initial: "running",
    states: { running: { invoke: { src, onDone: "done" } }, done: {} },
  } as never)
}

describe("Query actor adapters", () => {
  it("uses the injected client cache for immediate one-shot hits and client replacement", async () => {
    let requests = 0
    const options = {
      queryKey: ["profile"] as const,
      staleTime: Infinity,
      queryFn: async () => {
        requests += 1

        return "network"
      },
    }
    const first = newClient()
    const second = newClient()

    first.setQueryData(options.queryKey, "first cache")
    second.setQueryData(options.queryKey, "second cache")
    const service = fromQuery(first, options)
    const replacement = fromQuery(second, options)
    const signal = new AbortController().signal

    expect(await service.run(undefined, signal, noEvent)).toBe("first cache")
    expect(await replacement.run(undefined, signal, noEvent)).toBe(
      "second cache",
    )
    expect(requests).toBe(0)
  })

  it("does not cancel a QueryClient fetch when its actor signal aborts", async () => {
    const client = newClient()
    const controller = new AbortController()
    const request = deferred<string>()
    let queryAborts = 0
    const pending = fromQuery(client, {
      queryKey: ["shared-fetch"] as const,
      retry: false,
      queryFn: ({ signal }) => {
        signal.addEventListener("abort", () => {
          queryAborts += 1
        })

        return request.promise
      },
    }).run(undefined, controller.signal, () => undefined)

    controller.abort()
    expect(queryAborts).toBe(0)
    request.resolve("still cached")

    await expect(pending).resolves.toBe("still cached")
    expect(client.getQueryData(["shared-fetch"])).toBe("still cached")
  })

  it("delegates synchronous values, throws, and thenables to Query's real clients", async () => {
    const client = newClient()
    const signal = new AbortController().signal
    const customThenable = {
      // oxlint-disable-next-line unicorn/no-thenable -- Deliberate PromiseLike assimilation regression.
      then(resolve: (value: string) => void) {
        resolve("thenable")
      },
    }

    await expect(
      fromQuery(client, {
        queryKey: ["sync-value"] as const,
        queryFn: () => "sync",
      }).run(undefined, signal, noEvent),
    ).resolves.toBe("sync")
    await expect(
      fromQuery(client, {
        queryKey: ["sync-throw"] as const,
        queryFn: () => {
          throw new Error("query failed synchronously")
        },
      }).run(undefined, signal, noEvent),
    ).rejects.toThrow("query failed synchronously")
    await expect(
      fromQuery(client, {
        queryKey: ["thenable"] as const,
        queryFn: () => customThenable as unknown as Promise<string>,
      }).run(undefined, signal, noEvent),
    ).resolves.toBe("thenable")

    const syncMutation = fromMutation<string, Error, string>(client, {
      mutation: {
        mutationFn: (value) => `sync:${value}` as unknown as Promise<string>,
      },
    })
    const throwingMutation = fromMutation<string, Error, void>(client, {
      mutation: {
        mutationFn: () => {
          throw new Error("mutation failed synchronously")
        },
      },
    })
    const thenableMutation = fromMutation<string, Error, void>(client, {
      mutation: {
        mutationFn: () => customThenable as unknown as Promise<string>,
      },
    })

    await expect(syncMutation.run("value", signal, noEvent)).resolves.toBe(
      "sync:value",
    )
    await expect(
      throwingMutation.run(undefined, signal, noEvent),
    ).rejects.toThrow("mutation failed synchronously")
    await expect(
      thenableMutation.run(undefined, signal, noEvent),
    ).resolves.toBe("thenable")
  })

  it("does no work for pre-aborted invocations and cleans up an abort during observer setup", async () => {
    const client = newClient()
    const controller = new AbortController()

    controller.abort(new Error("caller exited"))
    let queryCalls = 0
    let mutationCalls = 0

    expect(() =>
      fromQuery(client, {
        queryKey: ["pre-aborted-query"] as const,
        queryFn: () => {
          queryCalls += 1

          return "unused"
        },
      }).run(undefined, controller.signal, noEvent),
    ).toThrow("caller exited")

    const observer = fromQueryObserver(
      client,
      {
        queryKey: ["pre-aborted-observer"] as const,
        queryFn: async () => "unused",
      },
      (result) => ({ type: "UPDATE", data: result.data }),
    )

    expect(observer.run(undefined, controller.signal, noEvent)).toBeUndefined()
    expect(
      client.getQueryCache().find({ queryKey: ["pre-aborted-observer"] }),
    ).toBeUndefined()

    const mutation = fromMutation<string, Error, void>(client, {
      mutation: {
        mutationFn: async () => {
          mutationCalls += 1

          return "unused"
        },
      },
    })

    await expect(
      mutation.run(undefined, controller.signal, noEvent),
    ).rejects.toThrow("caller exited")
    expect(queryCalls).toBe(0)
    expect(mutationCalls).toBe(0)

    client.setQueryData(["abort-during-setup"], "cached")
    const setupController = new AbortController()
    let delivered = 0
    const setupObserver = fromQueryObserver(
      client,
      {
        queryKey: ["abort-during-setup"] as const,
        queryFn: async () => "unused",
        staleTime: Infinity,
      },
      (result) => {
        setupController.abort()

        return { type: "UPDATE", data: result.data }
      },
    )

    expect(
      setupObserver.run(undefined, setupController.signal, () => {
        delivered += 1
      }),
    ).toBeUndefined()
    expect(delivered).toBe(0)
    expect(
      client
        .getQueryCache()
        .find({ queryKey: ["abort-during-setup"] })
        ?.getObserversCount(),
    ).toBe(0)
  })

  it("unsubscribes only the exiting observer while shared query data remains cached", () => {
    const client = newClient()
    const queryKey = ["shared"] as const

    client.setQueryData(queryKey, "cached")
    type Update = { readonly type: "UPDATE"; readonly data: string | undefined }
    const service = fromQueryObserver(
      client,
      { queryKey, queryFn: async () => "unused", staleTime: Infinity },
      (result: QueryObserverResult<string, Error>): Update => ({
        type: "UPDATE",
        data: result.data,
      }),
    )
    const firstEvents: Update[] = []
    const secondEvents: Update[] = []
    const first = service.run(
      undefined,
      new AbortController().signal,
      (event) => firstEvents.push(event),
    )
    const second = service.run(
      undefined,
      new AbortController().signal,
      (event) => secondEvents.push(event),
    )

    expect(firstEvents.at(-1)?.data).toBe("cached")
    expect(secondEvents.at(-1)?.data).toBe("cached")

    if (typeof first === "function") first()
    client.setQueryData(queryKey, "updated")
    expect(firstEvents.at(-1)?.data).toBe("cached")
    expect(secondEvents.at(-1)?.data).toBe("updated")
    expect(client.getQueryData(queryKey)).toBe("updated")

    if (typeof second === "function") second()
  })

  it("retains cached data in a background error result and honors explicit retries", async () => {
    const client = newClient()
    const queryKey = ["refresh"] as const

    client.setQueryData(queryKey, "stale data")
    const failure = deferred<string>()

    type Refresh = {
      readonly type: "REFRESH"
      readonly data: string | undefined
      readonly error: Error | null
    }
    const observer = fromQueryObserver(
      client,
      {
        queryKey,
        queryFn: () => failure.promise,
        staleTime: Infinity,
        retry: false,
      },
      (result: QueryObserverResult<string, Error>): Refresh => ({
        type: "REFRESH",
        data: result.data,
        error: result.error,
      }),
    )
    const results: Refresh[] = []
    const unsubscribe = observer.run(
      undefined,
      new AbortController().signal,
      (event) => results.push(event),
    )
    const refresh = client.invalidateQueries({ queryKey })

    failure.reject(new Error("background failed"))
    await refresh
    expect(results.at(-1)?.data).toBe("stale data")
    expect(results.at(-1)?.error?.message).toBe("background failed")

    if (typeof unsubscribe === "function") unsubscribe()

    let attempts = 0
    const retryClient = newClient()
    const result = await fromQuery(retryClient, {
      queryKey: ["retry"] as const,
      retry: 1,
      retryDelay: 0,
      queryFn: async () => {
        attempts += 1

        if (attempts === 1) throw new Error("transient")

        return "ok"
      },
    }).run(undefined, new AbortController().signal, () => undefined)

    expect(result).toBe("ok")
    expect(attempts).toBe(2)
  })

  it("keeps post-commit invalidation failures distinct from mutation failure", async () => {
    const client = newClient()
    const mutation = fromMutation<
      string,
      Error,
      { id: string },
      unknown,
      never,
      { type: "INVALIDATION_FAILED"; error: unknown }
    >(client, {
      mutation: {
        mutationKey: ["save"],
        mutationFn: async ({ id }) => `saved:${id}`,
      },
      invalidate: async () => {
        throw new Error("refresh failed")
      },
      onInvalidationError: (error) =>
        ({ type: "INVALIDATION_FAILED", error }) as const,
    })
    const events: { readonly type: string; readonly error?: unknown }[] = []
    const output = await mutation.run(
      { id: "42" },
      new AbortController().signal,
      (event) => events.push(event),
    )

    expect(output).toBe("saved:42")
    expect(events).toEqual([
      { type: "INVALIDATION_FAILED", error: expect.any(Error) },
    ])
  })

  it("detaches the local MutationObserver on abort without claiming mutation rollback", async () => {
    const client = newClient()
    const command = deferred<string>()
    let resultEvents = 0
    const service = fromMutation<string, Error, void>(client, {
      mutation: { mutationFn: () => command.promise },
      mapResult: () => {
        resultEvents += 1

        return undefined
      },
    })
    const controller = new AbortController()
    const running = service.run(undefined, controller.signal, () => undefined)
    const pendingUpdates = resultEvents

    controller.abort()
    command.resolve("committed")
    expect(await running).toBe("committed")
    expect(resultEvents).toBe(pendingUpdates)
  })

  it("maps mutation updates from pending onward and never delivers the initial idle result", async () => {
    const client = newClient()
    const statuses: string[] = []
    const service = fromMutation<
      string,
      Error,
      string,
      unknown,
      { type: string }
    >(client, {
      mutation: { mutationFn: async (id) => `saved:${id}` },
      mapResult: (result) => {
        statuses.push(result.status)

        return { type: `MUTATION_${result.status.toUpperCase()}` }
      },
    })
    const events: { readonly type: string }[] = []

    await service.run("1", new AbortController().signal, (event) =>
      events.push(event),
    )
    expect(statuses).toEqual(["pending", "success"])
    expect(events.map((event) => event.type)).toEqual([
      "MUTATION_PENDING",
      "MUTATION_SUCCESS",
    ])
  })

  describe("restoring a checkpoint taken while a service ran", () => {
    const restore = {
      context: (value: unknown) => value as Record<string, never>,
    }

    it("restarts read-only query services without approval", async () => {
      const client = newClient()
      let fetches = 0
      const queryFn = async () => {
        fetches += 1

        return "data"
      }

      const seen: string[] = []
      const machines = [
        fromQuery(client, { queryKey: ["once"], queryFn }),
        fromQueryObserver(
          client,
          { queryKey: ["watched"], queryFn },
          (result) => {
            seen.push(result.status)

            return undefined
          },
        ),
      ].map(machineWith)

      for (const machine of machines) {
        const original = createActor(machine).start()
        const checkpoint = original.getPersistedSnapshot()

        original.stop()
        const restored = restoreActor(machine, {
          snapshot: checkpoint,
          restore,
        }).start()

        expect(restored.getSnapshot().status).toBe("active")
        restored.stop()
      }

      expect(fetches).toBeGreaterThan(0)
      expect(seen.length).toBeGreaterThan(0)
    })

    it("still requires approval to restart a mutation", () => {
      const machine = machineWith(
        fromMutation(newClient(), { mutation: { mutationFn: async () => 1 } }),
      )
      const original = createActor(machine).start()
      const checkpoint = original.getPersistedSnapshot()

      original.stop()
      expect(() =>
        restoreActor(machine, { snapshot: checkpoint, restore }),
      ).toThrow(/restart approval/)
    })
  })
})
