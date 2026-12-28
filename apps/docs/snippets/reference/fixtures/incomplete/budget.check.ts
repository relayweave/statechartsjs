import { defineCheck } from "@relayweave/statecharts/verification"
import { toggle } from "../machine"

export default defineCheck(toggle, {
  name: "tiny budget",
  events: [{ type: "FLIP" }],
  invariants: { active: (snapshot) => snapshot.status === "active" },
  bounds: { depth: 5, executions: 2 },
})
