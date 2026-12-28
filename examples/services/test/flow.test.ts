import { QueryClient } from "@tanstack/query-core"
import { createActor, setup } from "@relayweave/statecharts"
import { fromQuery } from "@relayweave/statecharts-query"
import { expect, it } from "vitest"
import { runReview } from "../src/flow.js"

it("uses the same model with a custom promise or the application's actual Query client", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })

  try {
    expect(await runReview("custom")).toBe("saved:review-42")
    expect(client.getQueryData(["review", "42"])).toBeUndefined()
    expect(await runReview("query", client)).toBe("saved:review-42")
    expect(client.getQueryData(["review", "42"])).toBe("saved:review-42")
  } finally {
    client.clear()
  }
})

it("does not silently substitute a fake provider when the Query client is missing", async () => {
  await expect(runReview("query")).rejects.toThrow("existing QueryClient")
})

it("runs sync values, sync errors, and custom thenables through Query and the real engine", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const customThenable = {
    // oxlint-disable-next-line unicorn/no-thenable -- Deliberate external PromiseLike producer.
    then(resolve: (value: string) => void) {
      resolve("thenable")
    },
  }
  const start = (
    queryKey: readonly string[],
    queryFn: () => string | Promise<string>,
  ) => {
    const machine = setup({
      actors: {
        load: fromQuery(client, { queryKey, queryFn }),
      },
    }).createMachine({
      initial: "loading",
      states: {
        loading: {
          invoke: { src: "load", onDone: "done", onError: "failed" },
        },
        done: { type: "final" },
        failed: {},
      },
    })
    const actor = createActor(machine)
    const settled = Promise.withResolvers<void>()
    const subscription = actor.subscribe((snapshot) => {
      if (snapshot.status === "done" || snapshot.matches("failed"))
        settled.resolve(undefined)
    })

    actor.start()

    return {
      actor,
      settled: settled.promise,
      stop() {
        subscription.unsubscribe()
        actor.stop()
      },
    }
  }

  const sync = start(["sync-engine"], () => "sync")
  const thrown = start(["throw-engine"], () => {
    throw new Error("synchronous query failure")
  })
  const thenable = start(
    ["thenable-engine"],
    () => customThenable as unknown as Promise<string>,
  )

  try {
    await Promise.all([sync.settled, thrown.settled, thenable.settled])
    expect(sync.actor.getSnapshot().status).toBe("done")
    expect(client.getQueryData(["sync-engine"])).toBe("sync")
    expect(thrown.actor.getSnapshot().matches("failed")).toBe(true)
    expect(thenable.actor.getSnapshot().status).toBe("done")
    expect(client.getQueryData(["thenable-engine"])).toBe("thenable")
  } finally {
    sync.stop()
    thrown.stop()
    thenable.stop()
    client.clear()
  }
})
