import { defineCheck } from "@relayweave/statecharts/verification"
import { toggle } from "../machine"

export default defineCheck(toggle, {
  name: "toggle stays active",
  events: [{ type: "FLIP" }],
  invariants: { active: (snapshot) => snapshot.status === "active" },
  bounds: { depth: 3, executions: 20 },
})
