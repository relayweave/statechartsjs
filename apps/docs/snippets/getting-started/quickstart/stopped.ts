import { createActor, payload, setup } from "@relayweave/statecharts"

const wallet = setup<{ context: { balance: number } }>()({
  events: { WITHDRAW: payload<{ amount: number }>() },
}).createMachine({
  id: "wallet",
  context: { balance: 10 },
  initial: "open",
  states: {
    open: {
      on: {
        WITHDRAW: {
          actions: ({ event }) => {
            if (event.amount < 0) throw new Error("amount must not be negative")
          },
        },
      },
    },
  },
})

const actor = createActor(wallet).start()

actor.send({ type: "WITHDRAW", amount: -5 })
actor.send({ type: "WITHDRAW", amount: 5 }) // ignored: the actor has stopped

const { status, error } = actor.getSnapshot()

console.log(status)
console.log(error instanceof Error ? error.message : error)
