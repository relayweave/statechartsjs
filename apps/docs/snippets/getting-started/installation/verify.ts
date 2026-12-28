import { createActor, createMachine } from "@relayweave/statecharts"

const lightMachine = createMachine({
  id: "light",
  initial: "off",
  states: {
    off: { on: { TOGGLE: "on" } },
    on: { on: { TOGGLE: "off" } },
  },
})

const actor = createActor(lightMachine).start()

actor.send({ type: "TOGGLE" })
console.log(actor.getSnapshot().value)
actor.stop()
