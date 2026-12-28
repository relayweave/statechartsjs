import { createMachine } from "@relayweave/statecharts"

export const toggle = createMachine({
  id: "toggle",
  initial: "off",
  states: {
    off: { on: { FLIP: "on" } },
    on: { on: { FLIP: "off" } },
  },
})
