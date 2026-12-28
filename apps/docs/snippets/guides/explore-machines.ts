//#region machine
import {
  assign,
  event,
  fromPromise,
  payload,
  setup,
} from "@relayweave/statecharts"

export const submitApplication = fromPromise<{ receipt: string }, string>(
  async ({ input }) => ({ receipt: `receipt-${input}` }),
)

export const applicationMachine = setup<{
  context: { email: string; receipt: string; error: string }
}>()({
  events: {
    SET_EMAIL: payload<{ email: string }>(),
    SUBMIT: event(),
    RESET: event(),
  },
  actors: { submitApplication },
}).createMachine({
  id: "application",
  context: { email: "", receipt: "", error: "" },
  initial: "form",
  on: { RESET: ".form" },
  states: {
    form: {
      on: {
        SET_EMAIL: {
          actions: assign(({ event: edit }) => ({ email: edit.email })),
        },
        SUBMIT: {
          guard: ({ context }) => context.email.includes("@"),
          target: "submitting",
        },
      },
    },
    submitting: {
      invoke: {
        id: "submit",
        src: "submitApplication",
        input: ({ context }) => context.email,
        onDone: {
          target: "accepted",
          actions: assign(({ event: done }) => ({
            receipt: done.output.receipt,
          })),
        },
        onError: "failed",
      },
    },
    accepted: { type: "final" },
    failed: { on: { SUBMIT: "submitting" } },
  },
})
//#endregion machine

//#region scenarios
import {
  defineScenario,
  serviceCases,
} from "@relayweave/statecharts/verification"

const submissions = serviceCases(submitApplication, {
  resolve: [{ receipt: "r-1" }],
  reject: ["offline"],
})

export const acceptedFirstTry = defineScenario(applicationMachine, {
  name: "Accepted on the first attempt",
  services: [submissions],
  steps: [
    { type: "event", event: { type: "SET_EMAIL", email: "ada@example.com" } },
    { type: "event", event: { type: "SUBMIT" } },
    { type: "resolve", service: 0, outcome: 0 },
  ],
})

export const retryAfterFailure = defineScenario(applicationMachine, {
  name: "Retry after the service fails",
  services: [submissions],
  steps: [
    { type: "event", event: { type: "SET_EMAIL", email: "ada@example.com" } },
    { type: "event", event: { type: "SUBMIT" } },
    { type: "reject", service: 0, outcome: 0 },
    { type: "event", event: { type: "SUBMIT" } },
    { type: "resolve", service: 1, outcome: 0 },
  ],
})

export default [acceptedFirstTry, retryAfterFailure]
//#endregion scenarios
