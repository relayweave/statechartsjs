import { QueryClient } from "@tanstack/query-core"
import { createActor, createMachine, waitFor } from "@relayweave/statecharts"
import {
  fromMutation,
  fromQuery,
  fromQueryObserver,
} from "@relayweave/statecharts-query"
import { expect, test } from "vitest"

const assign = (assignment: unknown) => ({
  type: "relayweave.assign",
  assignment,
})

const quietClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } })

test("fromQuery fetches through the client cache and maps a failure to onError", async () => {
  const client = quietClient()
  let calls = 0
  const user = fromQuery(client, {
    queryKey: ["user"],
    queryFn: () => {
      calls++

      return Promise.resolve({ name: "Ada" })
    },
    staleTime: Infinity,
  })
  const machine = createMachine({
    id: "load",
    initial: "loading",
    states: {
      loading: { invoke: { src: user, onDone: "ready", onError: "failed" } },
      ready: {},
      failed: {},
    },
  } as never)

  for (let run = 0; run < 2; run++) {
    const actor = createActor(machine as never).start()

    await waitFor(actor, (snapshot) => snapshot.matches("ready"))
    actor.stop()
  }

  expect(calls).toBe(1)
  expect(user.logicType).toBe("promise")

  const broken = fromQuery(client, {
    queryKey: ["broken"],
    queryFn: () => Promise.reject(new Error("nope")),
  })
  const failing = createMachine({
    id: "fail",
    initial: "loading",
    states: {
      loading: { invoke: { src: broken, onDone: "ready", onError: "failed" } },
      ready: {},
      failed: {},
    },
  } as never)
  const actor = createActor(failing as never).start()

  await waitFor(actor, (snapshot) => snapshot.matches("failed"))
  actor.stop()
})

test("fromQuery does not start work for an already-aborted invocation", () => {
  const client = quietClient()
  let calls = 0
  const logic = fromQuery(client, {
    queryKey: ["never"],
    queryFn: () => {
      calls++

      return Promise.resolve(1)
    },
  })

  expect(() =>
    logic.run(
      undefined,
      AbortSignal.abort(),
      () => {},
      () => {},
    ),
  ).toThrow("This operation was aborted")
  expect(calls).toBe(0)
})

test("fromQueryObserver sends mapped events and skips undefined", async () => {
  const client = quietClient()
  const seen: string[] = []
  const watch = fromQueryObserver(
    client,
    { queryKey: ["count"], queryFn: () => Promise.resolve(5) },
    (result) => {
      seen.push(result.status)

      return result.status === "success"
        ? ({ type: "LOADED", value: result.data } as const)
        : undefined
    },
  )
  const machine = createMachine({
    id: "obs",
    context: { value: 0 },
    initial: "watching",
    states: {
      watching: {
        invoke: { src: watch },
        on: {
          LOADED: {
            target: "loaded",
            actions: {
              type: "relayweave.assign",
              assignment: ({ event }: { event: { value: number } }) => ({
                value: event.value,
              }),
            },
          },
        },
      },
      loaded: {},
    },
  } as never)
  const actor = createActor(machine as never).start()
  const snapshot = await waitFor(actor, (value) => value.matches("loaded"))

  expect(snapshot.context).toEqual({ value: 5 })
  expect(seen[0]).toBe("pending")
  expect(watch.logicType).toBe("callback")
  actor.stop()
})

test("fromQueryObserver routes a mapper failure as a service error", async () => {
  const client = quietClient()
  const watch = fromQueryObserver(
    client,
    { queryKey: ["mapper"], queryFn: () => Promise.resolve(1) },
    () => {
      throw new Error("mapper failed")
    },
  )
  const machine = createMachine({
    id: "obs",
    initial: "watching",
    states: {
      watching: { invoke: { src: watch, onError: "failed" } },
      failed: {},
    },
  } as never)
  const actor = createActor(machine as never).start()

  const snapshot = await waitFor(actor, (value) => value.matches("failed"))

  expect(snapshot.status).toBe("active")
  actor.stop()
})

test("fromMutation resolves with the data and reports an invalidation failure as an event", async () => {
  const client = quietClient()
  const save = fromMutation(client, {
    mutation: {
      mutationFn: (variables: { n: number }) =>
        Promise.resolve(variables.n * 2),
    },
    invalidate: () => Promise.reject(new Error("stale")),
    onInvalidationError: (error) =>
      ({
        type: "INVALIDATION_FAILED",
        message: (error as Error).message,
      }) as const,
  })
  const machine = createMachine({
    id: "save",
    context: { result: 0, warning: "" },
    initial: "saving",
    states: {
      saving: {
        invoke: {
          src: save,
          input: { n: 2 },
          onDone: {
            target: "saved",
            actions: assign(({ event }: { event: { output: number } }) => ({
              result: event.output,
            })),
          },
          onError: "failed",
        },
        on: {
          INVALIDATION_FAILED: {
            actions: assign(({ event }: { event: { message: string } }) => ({
              warning: event.message,
            })),
          },
        },
      },
      saved: {},
      failed: {},
    },
  } as never)
  const actor = createActor(machine as never).start()
  const snapshot = await waitFor(actor, (value) => value.matches("saved"))

  expect(snapshot.context).toEqual({ result: 4, warning: "stale" })
  actor.stop()
})

test("fromMutation rejects when the mutation fails", async () => {
  const client = quietClient()
  const save = fromMutation(client, {
    mutation: { mutationFn: () => Promise.reject(new Error("denied")) },
  })
  const machine = createMachine({
    id: "save",
    initial: "saving",
    states: {
      saving: { invoke: { src: save, onDone: "saved", onError: "failed" } },
      saved: {},
      failed: {},
    },
  } as never)
  const actor = createActor(machine as never).start()

  const snapshot = await waitFor(actor, (value) => value.matches("failed"))

  expect(snapshot.matches("failed")).toBe(true)
  actor.stop()
})
