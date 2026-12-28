import {
  assign,
  event,
  fromCallback,
  fromPromise,
  payload,
  setup,
} from "@relayweave/statecharts"

//#region actions
export function createCheckout(audit: (line: string) => void) {
  return setup<{ context: { items: number } }>()({
    events: { ADD: event(), PAY: event() },
  }).createMachine({
    id: "checkout",
    context: { items: 0 },
    initial: "shopping",
    states: {
      shopping: {
        exit: () => audit("exit shopping"),
        on: {
          ADD: {
            actions: assign(({ context }) => ({ items: context.items + 1 })),
          },
          PAY: {
            target: "paid",
            actions: ({ context }) => audit(`pay ${context.items}`),
          },
        },
      },
      paid: { type: "final", entry: () => audit("enter paid") },
    },
  })
}
//#endregion actions

//#region promise
export type Receipt = { readonly receipt: string }
export type SaveRequest = (
  input: { readonly body: string },
  signal: AbortSignal,
) => Promise<Receipt>

export function createEditor(request: SaveRequest) {
  const save = fromPromise<Receipt, { body: string }>(({ input, signal }) =>
    request(input, signal),
  )

  return setup<{
    context: { body: string; receipt: string | null; error: string | null }
  }>()({
    events: { SAVE: event(), CANCEL: event(), RESTART: event() },
    actors: { save },
  }).createMachine({
    id: "editor",
    context: { body: "Hello", receipt: null, error: null },
    initial: "editing",
    states: {
      editing: { on: { SAVE: "saving" } },
      saving: {
        invoke: {
          id: "save",
          src: "save",
          input: ({ context }) => ({ body: context.body }),
          onDone: {
            target: "saved",
            actions: assign(({ event: done }) => ({
              receipt: done.output.receipt,
            })),
          },
          onError: {
            target: "failed",
            actions: assign(({ event: failure }) => ({
              error:
                failure.error instanceof Error
                  ? failure.error.message
                  : "unknown error",
            })),
          },
        },
        on: {
          CANCEL: "editing",
          RESTART: { target: "saving", reenter: true },
        },
      },
      saved: { type: "final" },
      failed: { on: { SAVE: "saving" } },
    },
  })
}
//#endregion promise

//#region callback
export type Subscribe = (
  onValue: (value: number) => void,
  onFailure: (error: unknown) => void,
) => () => void

export function createTicker(subscribe: Subscribe) {
  const feed = fromCallback<{ type: "PRICE"; value: number }, void>(
    ({ sendBack, sendError }) =>
      subscribe((value) => sendBack({ type: "PRICE", value }), sendError),
  )

  return setup<{ context: { latest: number | null } }>()({
    events: {
      PRICE: payload<{ value: number }>(),
      PAUSE: event(),
      RESUME: event(),
    },
    actors: { feed },
  }).createMachine({
    id: "ticker",
    context: { latest: null },
    initial: "live",
    states: {
      live: {
        invoke: { src: "feed", onError: "failed" },
        on: {
          PRICE: {
            actions: assign(({ event: price }) => ({ latest: price.value })),
          },
          PAUSE: "paused",
        },
      },
      paused: { on: { RESUME: "live" } },
      failed: {},
    },
  })
}
//#endregion callback

//#region child
export const confirmation = setup({
  types: {} as {
    context: { ms: number }
    input: { ms: number }
    output: { waitedMs: number }
  },
  delays: { wait: ({ context }) => context.ms },
}).createMachine({
  id: "confirmation",
  context: ({ input }) => ({ ms: input.ms }),
  output: ({ context }) => ({ waitedMs: context.ms }),
  initial: "waiting",
  states: {
    waiting: { after: { wait: "done" } },
    done: { type: "final" },
  },
})

export const order = setup<{
  context: { waitedMs: number | null }
}>()({
  events: { CONFIRM: event(), CANCEL: event() },
  actors: { confirmation },
}).createMachine({
  id: "order",
  context: { waitedMs: null },
  initial: "reviewing",
  states: {
    reviewing: { on: { CONFIRM: "confirming" } },
    confirming: {
      invoke: {
        id: "confirmation",
        src: "confirmation",
        input: { ms: 50 },
        onDone: {
          target: "confirmed",
          actions: assign(({ event: done }) => ({
            waitedMs: done.output.waitedMs,
          })),
        },
      },
      on: { CANCEL: "reviewing" },
    },
    confirmed: { type: "final" },
  },
})
//#endregion child
