import { assign, fromPromise, setup } from "@relayweave/statecharts"

type Context = { title: string; receipt: string }
type Event =
  | { type: "EDIT"; title: string }
  | { type: "REVIEW" }
  | { type: "APPROVE" }
  | { type: "RETRY" }

export function createReview(
  save: (title: string, signal: AbortSignal) => Promise<string>,
) {
  return setup({
    types: {} as { context: Context; events: Event; output: string },
    actors: {
      save: fromPromise<string, { title: string }>(({ input, signal }) =>
        save(input.title, signal),
      ),
    },
  }).createMachine({
    id: "plain-review",
    context: { title: "", receipt: "" },
    initial: "editing",
    output: ({ context }) => context.receipt,
    states: {
      editing: {
        on: {
          EDIT: { actions: assign(({ event }) => ({ title: event.title })) },
          REVIEW: {
            guard: ({ context }) => context.title.trim().length > 0,
            target: "review",
          },
        },
      },
      review: { on: { APPROVE: "saving" } },
      saving: {
        invoke: {
          src: "save",
          input: ({ context }: { context: Readonly<Context> }) => ({
            title: context.title,
          }),
          onDone: {
            target: "done",
            actions: assign(({ event }) => {
              if (typeof event.output !== "string")
                throw new Error("save output must be a string receipt")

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
}
