//#region contract
import {
  assign,
  createActor,
  emit,
  event,
  payload,
  setup,
} from "@relayweave/statecharts"

export type CheckoutOutput = { orderId: string; paid: number | null }

export const checkout = setup<{
  context: { orderId: string; paid: number | null }
  input: { orderId: string }
  output: CheckoutOutput
  emitted: { type: "checkout.paid"; orderId: string }
}>()({
  events: {
    PAY: payload<{ total: number }>(),
    CANCEL: event(),
  },
}).createMachine({
  context: ({ input }) => ({ orderId: input.orderId, paid: null }),
  output: ({ context }) => ({ orderId: context.orderId, paid: context.paid }),
  initial: "open",
  states: {
    open: {
      on: {
        PAY: {
          target: "paid",
          actions: [
            assign(({ event: pay }) => ({ paid: pay.total })),
            emit(({ context }) => ({
              type: "checkout.paid",
              orderId: context.orderId,
            })),
          ],
        },
        CANCEL: "cancelled",
      },
    },
    paid: { type: "final" },
    cancelled: { type: "final" },
  },
})
//#endregion contract

//#region contract-errors
export function checkTheContract(): void {
  // @ts-expect-error the contract declares input, so it is required
  createActor(checkout)
  // @ts-expect-error input fields keep their declared types
  createActor(checkout, { input: { orderId: 42 } })

  const actor = createActor(checkout, { input: { orderId: "A-1" } })

  // @ts-expect-error PAY requires its payload
  actor.send({ type: "PAY" })
  // @ts-expect-error payload fields keep their declared types
  actor.send({ type: "PAY", total: "12.50" })
  // @ts-expect-error only declared events can be sent
  actor.send({ type: "REFUND" })
  // @ts-expect-error CANCEL carries no payload, and extra fields are errors
  actor.send({ type: "CANCEL", reason: "changed my mind" })
  // @ts-expect-error the type field is reserved for the event name
  payload<{ type: string }>()
  // @ts-expect-error only declared emitted events can be observed
  actor.on("checkout.refunded", () => {})
  actor.on("checkout.paid", (message) => {
    console.log(message.orderId) // typed as string
  })
}
//#endregion contract-errors

//#region event-map
export const withEventMap = setup<{ context: { title: string } }>()({
  events: {
    RENAME: payload<{ title: string }>(),
    CLEAR: event(),
  },
}).createMachine({
  context: { title: "" },
  on: {
    RENAME: {
      actions: assign(({ event: rename }) => ({ title: rename.title })),
    },
    CLEAR: { actions: assign({ title: "" }) },
  },
})
//#endregion event-map

//#region event-union
export type TitleEvent = { type: "RENAME"; title: string } | { type: "CLEAR" }

export const withEventUnion = setup<{
  context: { title: string }
  events: TitleEvent
}>()({}).createMachine({
  context: { title: "" },
  on: {
    RENAME: {
      actions: assign(({ event: rename }) => ({ title: rename.title })),
    },
    CLEAR: { actions: assign({ title: "" }) },
  },
})
//#endregion event-union

//#region extend
export const pollerSetup = setup<{ context: { failures: number } }>()({
  events: { FAIL: event(), RESET: event() },
}).extend({
  actions: {
    countFailure: assign(({ context }) => ({ failures: context.failures + 1 })),
    clearFailures: assign({ failures: 0 }),
  },
  guards: {
    canRetry: ({ context }) => context.failures < 3,
  },
  delays: {
    backoff: ({ context }) => 100 * 2 ** context.failures,
  },
})

export const poller = pollerSetup.createMachine({
  context: { failures: 0 },
  initial: "waiting",
  states: {
    waiting: {
      on: {
        FAIL: { guard: "canRetry", actions: "countFailure", target: "backoff" },
        RESET: { actions: "clearFailures" },
      },
    },
    backoff: { after: { backoff: "waiting" } },
  },
})

export function misspelledNames(): void {
  pollerSetup.createMachine({
    context: { failures: 0 },
    // @ts-expect-error "clearFailure" is not a registered action
    entry: "clearFailure",
  })
  pollerSetup.createMachine({
    context: { failures: 0 },
    // @ts-expect-error "canRetry" is a guard, not an action
    entry: "canRetry",
  })
  pollerSetup.createMachine({
    context: { failures: 0 },
    on: {
      // @ts-expect-error "canRetryy" is not a registered guard
      FAIL: { guard: "canRetryy", target: "waiting" },
    },
    states: { waiting: {} },
  })
  pollerSetup.createMachine({
    context: { failures: 0 },
    initial: "waiting",
    states: {
      // @ts-expect-error "backof" is not a registered delay
      waiting: { after: { backof: "waiting" } },
    },
  })
}
//#endregion extend

//#region provide
import { fromPromise } from "@relayweave/statecharts"

export type Quote = { price: number }
export type QuoteInput = { sku: string }

export const pricing = setup<{ context: { price: number | null } }>()({
  events: { ASK: payload<{ sku: string }>() },
  actors: {
    fetchQuote: fromPromise<Quote, QuoteInput>(async ({ input, signal }) => {
      const response = await fetch(`/quotes/${input.sku}`, { signal })

      return (await response.json()) as Quote
    }),
  },
}).createMachine({
  context: { price: null },
  initial: "idle",
  states: {
    idle: { on: { ASK: "quoting" } },
    quoting: {
      invoke: {
        src: "fetchQuote",
        input: ({ event: ask }) => ({
          sku: ask.type === "ASK" ? ask.sku : "unknown",
        }),
        onDone: {
          target: "idle",
          actions: assign(({ event: done }) => ({ price: done.output.price })),
        },
      },
    },
  },
})

export const fixedPricing = pricing.provide({
  actors: {
    fetchQuote: fromPromise<Quote, QuoteInput>(async () => ({ price: 10 })),
  },
})
//#endregion provide

//#region provide-errors
export function badProvisions(): void {
  pricing.provide({
    actors: {
      // @ts-expect-error "fetchPrice" is not a registered actor
      fetchPrice: fromPromise<Quote, QuoteInput>(async () => ({ price: 1 })),
    },
  })
  pricing.provide({
    actors: {
      // @ts-expect-error the replacement must resolve to a Quote
      fetchQuote: fromPromise<string, QuoteInput>(async () => "ten"),
    },
  })
}
//#endregion provide-errors

//#region event-from
import type {
  ActorInput,
  ActorOutput,
  EventFrom,
} from "@relayweave/statecharts"

export type CheckoutEvent = EventFrom<typeof checkout>
// { type: "PAY"; total: number } | { type: "CANCEL" }

export function sendAll(
  send: (message: CheckoutEvent) => void,
  messages: readonly CheckoutEvent[],
): void {
  for (const message of messages) send(message)
}

const lookup = fromPromise<Quote, QuoteInput>(async () => ({ price: 10 }))

export type LookupInput = ActorInput<typeof lookup> // QuoteInput
export type LookupOutput = ActorOutput<typeof lookup> // Quote
//#endregion event-from

//#region derived-types
import type {
  ActorFrom,
  ContextFrom,
  SnapshotFrom,
  StateValueFrom,
} from "@relayweave/statecharts"

export type CheckoutActor = ActorFrom<typeof checkout>
export type CheckoutSnapshot = SnapshotFrom<typeof checkout>
export type CheckoutContext = ContextFrom<typeof checkout>
export type CheckoutValue = StateValueFrom<typeof checkout>

export function receipt(snapshot: CheckoutSnapshot): string | undefined {
  // `status` narrows the snapshot: `output` exists only once it is done.
  return snapshot.status === "done" ? snapshot.output.orderId : undefined
}
//#endregion derived-types

//#region state-paths
import { createMachine } from "@relayweave/statecharts"

export const lamp = setup()({
  events: { TOGGLE: event(), DIM: event() },
}).createMachine({
  initial: "off",
  states: {
    off: { on: { TOGGLE: "on" } },
    on: {
      initial: "bright",
      on: { TOGGLE: "off" },
      states: {
        bright: { on: { DIM: "dim" } },
        dim: {},
      },
    },
  },
})

export function lampIsDim(): boolean {
  const snapshot = createActor(lamp).getSnapshot()

  snapshot.matches("on.dim") // the full dotted path
  snapshot.matches({ on: "dim" }) // or its object form
  // @ts-expect-error `dim` is a child of `on`; a bare name never matches
  snapshot.matches("dim")
  // @ts-expect-error there is no `on.dimmed`
  snapshot.matches("on.dimmed")
  // @ts-expect-error an event name is not a state
  snapshot.matches("DIM")

  return snapshot.matches("on.dim")
}

// Without `setup`, the compiler does not know the state names: any string compiles.
export const untypedLamp = createMachine({
  initial: "off",
  states: { off: {}, on: {} },
})

export function untypedLampMatches(): boolean {
  return createActor(untypedLamp).getSnapshot().matches("anything.goes")
}
//#endregion state-paths
