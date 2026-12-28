import {
  defineScenario,
  serviceCases,
} from "@relayweave/statecharts/verification"
import { applicationMachine, saveDraft } from "./application.machine.js"

// Service steps address invocations in start order; outcomes index these cases.
const saves = serviceCases(saveDraft, {
  resolve: [{ receipt: "rw-001" }],
  reject: [{ message: "Local save rejected this address." }],
})

export default [
  defineScenario(applicationMachine, {
    name: "Save on first attempt",
    input: {},
    services: [saves],
    steps: [
      { type: "event", event: { type: "SUBMIT" } },
      { type: "event", event: { type: "SUBMIT" } },
      { type: "resolve", service: 0, outcome: 0 },
    ],
  }),
  defineScenario(applicationMachine, {
    name: "Failure then retry",
    input: { email: "fail@example.com" },
    services: [saves],
    steps: [
      { type: "event", event: { type: "SUBMIT" } },
      { type: "event", event: { type: "SUBMIT" } },
      { type: "reject", service: 0, outcome: 0 },
      { type: "event", event: { type: "RETRY" } },
      { type: "resolve", service: 1, outcome: 0 },
    ],
  }),
  defineScenario(applicationMachine, {
    name: "Return to notes through history",
    input: {},
    services: [saves],
    steps: [
      { type: "event", event: { type: "SUBMIT" } },
      { type: "event", event: { type: "OPEN_NOTES" } },
      { type: "event", event: { type: "EDIT" } },
      { type: "event", event: { type: "RETURN_TO_REVIEW" } },
      { type: "event", event: { type: "RETURN_TO_SUMMARY" } },
      { type: "event", event: { type: "SUBMIT" } },
      { type: "resolve", service: 0, outcome: 0 },
    ],
  }),
  defineScenario(applicationMachine, {
    name: "Review timer elapses before save",
    input: {},
    services: [saves],
    steps: [
      { type: "event", event: { type: "SUBMIT" } },
      { type: "timer", delay: 15_000 },
      { type: "event", event: { type: "SUBMIT" } },
      { type: "resolve", service: 0, outcome: 0 },
    ],
  }),
  defineScenario(applicationMachine, {
    name: "Reset during review, then save",
    input: {},
    services: [saves],
    steps: [
      { type: "event", event: { type: "SUBMIT" } },
      { type: "event", event: { type: "RESET" } },
      {
        type: "event",
        event: { type: "FIELD_CHANGED", field: "name", value: "Sam Rivera" },
      },
      {
        type: "event",
        event: {
          type: "FIELD_CHANGED",
          field: "email",
          value: "sam@example.com",
        },
      },
      { type: "event", event: { type: "SUBMIT" } },
      { type: "event", event: { type: "SUBMIT" } },
      { type: "resolve", service: 0, outcome: 0 },
    ],
  }),
]
