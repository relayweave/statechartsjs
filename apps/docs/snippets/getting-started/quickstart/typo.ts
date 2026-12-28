import { event, setup } from "@relayweave/statecharts"

export const machine = setup()({ events: { GO: event() } }).createMachine({
  id: "x",
  initial: "a",
  states: {
    a: { on: { GO: "bb" } },
    b: {},
  },
})
