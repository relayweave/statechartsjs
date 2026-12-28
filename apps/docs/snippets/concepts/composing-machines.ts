import {
  assign,
  createActor,
  emit,
  event,
  fromCallback,
  fromPromise,
  payload,
  setup,
} from "@relayweave/statecharts"

//#region child
export type PaymentResult = {
  readonly outcome: "approved" | "declined"
  readonly code: string | null
}
export type Authorize = (
  amountCents: number,
  signal: AbortSignal,
) => Promise<string>

/** The sub-workflow: typed `input` in, typed `output` out, nothing else. */
export function createPaymentFlow(authorize: Authorize) {
  const authorization = fromPromise<string, { amountCents: number }>(
    ({ input, signal }) => authorize(input.amountCents, signal),
  )

  return setup({
    types: {} as {
      context: { amountCents: number; code: string | null }
      input: { amountCents: number }
      output: PaymentResult
    },
    actors: { authorization },
  }).createMachine({
    id: "payment",
    version: "1",
    context: ({ input }) => ({ amountCents: input.amountCents, code: null }),
    output: ({ context }) => ({
      outcome: context.code === null ? "declined" : "approved",
      code: context.code,
    }),
    initial: "authorizing",
    states: {
      authorizing: {
        invoke: {
          id: "authorization",
          src: "authorization",
          input: ({ context }) => ({ amountCents: context.amountCents }),
          onDone: {
            target: "finished",
            actions: assign(({ event: done }) => ({ code: done.output })),
          },
          onError: "finished", // a decline is a result, not a failure
        },
      },
      finished: { type: "final" },
    },
  })
}

export function createOrder(authorize: Authorize) {
  return setup<{
    context: {
      totalCents: number
      receipt: PaymentResult | null
      failure: string | null
    }
  }>()({
    events: { PAY: event(), ABORT: event() },
    actors: { payment: createPaymentFlow(authorize) },
  }).createMachine({
    id: "order",
    version: "1",
    context: { totalCents: 4200, receipt: null, failure: null },
    initial: "cart",
    states: {
      cart: { on: { PAY: "paying" } },
      paying: {
        invoke: {
          id: "payment",
          src: "payment",
          input: ({ context }) => ({ amountCents: context.totalCents }),
          onDone: {
            target: "settled",
            actions: assign(({ event: done }) => ({ receipt: done.output })),
          },
          onError: {
            target: "failed",
            actions: assign(({ event: failure }) => ({
              failure:
                failure.error instanceof Error
                  ? failure.error.message
                  : "unknown error",
            })),
          },
        },
        on: { ABORT: "cart" },
      },
      settled: { type: "final" },
      failed: {},
    },
  })
}
//#endregion child

//#region relay
export const cartMachine = setup<{
  context: { orders: number }
  emitted: { type: "checkedOut"; orderId: string }
}>()({
  events: { CHECKOUT: payload<{ orderId: string }>(), CLOSE_SHOP: event() },
}).createMachine({
  id: "cart",
  context: { orders: 0 },
  initial: "open",
  states: {
    open: {
      on: {
        CHECKOUT: {
          actions: [
            assign(({ context }) => ({ orders: context.orders + 1 })),
            emit(({ event: checkout }) => ({
              type: "checkedOut",
              orderId: checkout.orderId,
            })),
          ],
        },
        CLOSE_SHOP: "closed",
      },
    },
    closed: { type: "final" },
  },
})

export const shippingMachine = setup<{
  context: { prepared: string[] }
}>()({
  events: { PREPARE: payload<{ orderId: string }>(), SHUT: event() },
}).createMachine({
  id: "shipping",
  context: { prepared: [] },
  initial: "packing",
  states: {
    packing: {
      on: {
        PREPARE: {
          actions: assign(({ context, event: prepare }) => ({
            prepared: [...context.prepared, prepare.orderId],
          })),
        },
        SHUT: "shut",
      },
    },
    shut: { type: "final" },
  },
})

/** The application owns both actors and the wiring between them. */
export function createFulfilment() {
  const cart = createActor(cartMachine)
  const shipping = createActor(shippingMachine)

  // Cart output -> shipping input. Runs inside the cart's own step.
  const relay = cart.on("checkedOut", ({ orderId }) =>
    shipping.send({ type: "PREPARE", orderId }),
  )
  // The cart finishing or stopping is the signal to close shipping.
  const closing = cart.subscribe({
    complete: () => shipping.send({ type: "SHUT" }),
  })

  cart.start()
  shipping.start()

  const disconnect = () => {
    relay.unsubscribe()
    closing.unsubscribe()
  }

  return {
    cart,
    shipping,
    disconnect,
    stop() {
      disconnect()
      cart.stop()
      shipping.stop()
    },
  }
}
//#endregion relay

//#region bridge
export type Job = { readonly type: "JOB"; readonly id: string }

/** An application-owned channel. It does not buffer: nobody listening, no delivery. */
export interface Bus<E> {
  readonly size: number
  publish(message: E): void
  subscribe(listener: (event: E) => void): () => void
}

export function createBus<E>(): Bus<E> {
  const listeners = new Set<(event: E) => void>()

  return {
    get size() {
      return listeners.size
    },
    publish(message) {
      for (const listener of listeners) listener(message)
    },
    subscribe(listener) {
      listeners.add(listener)

      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export function createWorker(bus: Bus<Job>) {
  // The state's lifetime is the subscription's lifetime.
  const jobs = fromCallback<Job, void>(({ sendBack }) =>
    bus.subscribe(sendBack),
  )

  return setup<{ context: { handled: string[] } }>()({
    events: {
      JOB: payload<{ id: string }>(),
      PAUSE: event(),
      RESUME: event(),
    },
    actors: { jobs },
  }).createMachine({
    id: "worker",
    context: { handled: [] },
    initial: "listening",
    states: {
      listening: {
        invoke: { src: "jobs" },
        on: {
          JOB: {
            actions: assign(({ context, event: job }) => ({
              handled: [...context.handled, job.id],
            })),
          },
          PAUSE: "paused",
        },
      },
      paused: { on: { RESUME: "listening" } },
    },
  })
}

export function createBackOffice() {
  const bus = createBus<Job>()
  const cart = createActor(cartMachine)
  const worker = createActor(createWorker(bus))

  // Cart output -> bus. The worker's state decides whether it hears it.
  const feed = cart.on("checkedOut", ({ orderId }) =>
    bus.publish({ type: "JOB", id: orderId }),
  )

  cart.start()
  worker.start()

  return {
    bus,
    cart,
    worker,
    stop() {
      feed.unsubscribe()
      cart.stop()
      worker.stop()
    },
  }
}
//#endregion bridge
