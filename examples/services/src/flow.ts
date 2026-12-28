import { QueryClient } from "@tanstack/query-core"
import {
  assign,
  createActor,
  fromPromise,
  setup,
} from "@relayweave/statecharts"
import { fromQuery } from "@relayweave/statecharts-query"

export const reviewMachine = setup({
  types: {} as {
    context: { receipt: string }
    events: { type: "APPROVE" } | { type: "RETRY" }
    output: string
  },
  actors: { save: fromPromise<string, void>(async () => "saved:review-42") },
}).createMachine({
  id: "provider-neutral-review",
  context: { receipt: "" },
  initial: "review",
  output: ({ context }) => context.receipt,
  states: {
    review: { on: { APPROVE: "saving" } },
    saving: {
      invoke: {
        src: "save",
        onDone: {
          target: "done",
          actions: assign(({ event }) => {
            if (typeof event.output !== "string")
              throw new Error("save must return a receipt string")

            return { receipt: event.output }
          }),
        },
        onError: "error",
      },
    },
    error: { on: { RETRY: "saving" } },
    done: { type: "final" },
  },
})

export async function runReview(
  provider: "custom" | "query",
  client?: QueryClient,
): Promise<string> {
  if (provider === "query" && client === undefined)
    throw new Error(
      "Query provider requires the application's existing QueryClient",
    )

  const model =
    provider === "query" && client !== undefined
      ? reviewMachine.provide({
          actors: {
            save: fromQuery(client, {
              queryKey: ["review", "42"],
              queryFn: async () => "saved:review-42",
              retry: false,
              staleTime: Infinity,
            }),
          },
        })
      : reviewMachine
  const actor = createActor(model)

  const { promise, resolve, reject } = Promise.withResolvers<string>()
  const subscription = actor.subscribe({
    next(snapshot) {
      if (snapshot.status === "done") {
        subscription.unsubscribe()

        if (typeof snapshot.output === "string") resolve(snapshot.output)
        else reject(new Error("review completed without its receipt"))
      }

      if (snapshot.matches("error")) {
        subscription.unsubscribe()
        actor.stop()
        reject(new Error("save failed"))
      }
    },
    error: reject,
  })

  actor.start()
  actor.send({ type: "APPROVE" })

  return promise
}
