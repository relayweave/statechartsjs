import { defineCheck } from "@relayweave/statecharts/verification"
import { toggle } from "../machine"

export default [
  defineCheck(toggle, {
    name: "never on",
    events: [{ type: "FLIP" }],
    invariants: { neverOn: (snapshot) => !snapshot.matches("on") },
    bounds: { depth: 3, executions: 20 },
  }),
]
