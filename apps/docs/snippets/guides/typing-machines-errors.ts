//#region reading-errors
import { createActor, event, fromPromise, setup } from "@relayweave/statecharts"

const author = setup<{ context: { total: number } }>()({
  events: { PAY: event(), CANCEL: event() },
  actors: { charge: fromPromise(async () => "receipt") },
}).extend({
  actions: { notify: () => {} },
  guards: { canPay: () => true },
})

export const checkout = author.createMachine({
  context: { total: 0 },
  initial: "cart",
  states: { cart: { on: { PAY: "paid" } }, paid: {} },
})

export function mistakes(): void {
  author.createMachine({
    context: { total: 0 },
    initial: "cart",
    // @ts-expect-error misspelled state target
    states: { cart: { on: { PAY: "paidd" } }, paid: {} },
  })
  author.createMachine({
    context: { total: 0 },
    initial: "cart",
    states: {
      cart: {
        // @ts-expect-error misspelled guard name
        on: { PAY: { target: "paid", guard: "canPays" } },
      },
      paid: {},
    },
  })
  author.createMachine({
    context: { total: 0 },
    initial: "cart",
    states: {
      // @ts-expect-error misspelled action name
      cart: { entry: "notfy" },
    },
  })
  // @ts-expect-error misspelled event type
  createActor(checkout).send({ type: "PAYY" })
  checkout.provide({
    // @ts-expect-error replacement for a guard that was never registered
    guards: { canPays: () => true },
  })
}
//#endregion reading-errors
