import { defineScenario } from "@relayweave/statecharts/verification"
import { releaseMachine } from "./release.machine.js"

export default defineScenario(releaseMachine, {
  name: "Checks pass while approval lands",
  steps: [
    { type: "event", event: { type: "RUN_CHECKS" } },
    { type: "event", event: { type: "RUN_CHECKS" } },
  ],
})
