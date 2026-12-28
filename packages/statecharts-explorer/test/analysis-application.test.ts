import { expect, it } from "vitest"
import { fromPromise, setup } from "@relayweave/statecharts"
import {
  defineScenario,
  serviceCases,
} from "@relayweave/statecharts/verification"
import { analyzeMachine, buildExplorerMachine } from "../src/index.js"

type FormContext = {
  readonly name: string
  readonly email: string
  readonly attempts: number
}
type FormInput = { readonly name?: string; readonly email?: string }
type FormEvent =
  | { readonly type: "SUBMIT" }
  | { readonly type: "RETRY" }
  | { readonly type: "EDIT" }
  | { readonly type: "OPEN_NOTES" }
  | { readonly type: "RETURN_TO_SUMMARY" }
  | { readonly type: "RETURN_TO_REVIEW" }
  | { readonly type: "RESET" }
  | {
      readonly type: "FIELD_CHANGED"
      readonly field: "name" | "email"
      readonly value: string
    }
const saveDraft = fromPromise<
  { readonly receipt: string },
  { readonly name: string; readonly email: string; readonly attempt: number }
>(({ input }) => Promise.resolve({ receipt: `${input.name}-${input.attempt}` }))

const applicationMachine = setup<{
  context: FormContext
  events: FormEvent
  input: FormInput
}>()({ actors: { saveDraft } })
  .extend({
    guards: {
      completeForm: ({ context }) =>
        context.name.trim().length > 0 && context.email.includes("@"),
    },
  })
  .createMachine({
    id: "application",
    initial: "editing",
    context: ({ input }) => ({
      name: input?.name ?? "Jordan Lee",
      email: input?.email ?? "jordan@example.com",
      attempts: 0,
    }),
    states: {
      editing: {
        on: {
          SUBMIT: [{ guard: "completeForm", target: "review" }, {}],
        },
      },
      review: {
        initial: "summary",
        after: { "15000": { actions: () => undefined } },
        on: {
          EDIT: "editing",
          SUBMIT: "saving",
        },
        states: {
          summary: { on: { OPEN_NOTES: "notes" } },
          notes: { on: { RETURN_TO_SUMMARY: "summary", SUBMIT: undefined } },
          remember: { type: "history", history: "shallow", target: "summary" },
        },
      },
      saving: {
        invoke: {
          id: "saveDraft",
          src: "saveDraft",
          input: ({ context }) => ({
            name: context.name,
            email: context.email,
            attempt: context.attempts,
          }),
          onDone: "complete",
          onError: "error",
        },
      },
      error: { on: { RETRY: "saving", EDIT: "editing" } },
      complete: { type: "final" },
    },
    on: {
      RESET: { target: ".editing" },
      RETURN_TO_REVIEW: ".review.remember",
      "*": { actions: () => undefined },
    },
  })

it("prefers the first-submit route and records one path per disruption", async () => {
  const saves = serviceCases(saveDraft, {
    resolve: [{ receipt: "rw-001" }],
    reject: [{ message: "save rejected" }],
  })
  const firstAttempt = defineScenario(applicationMachine, {
    name: "Save on first attempt",
    input: {},
    services: [saves],
    steps: [
      { type: "event", event: { type: "SUBMIT" } },
      { type: "event", event: { type: "SUBMIT" } },
      { type: "resolve", service: 0, outcome: 0 },
    ],
  })
  const failureThenRetry = defineScenario(applicationMachine, {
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
  })
  const resetThenSave = defineScenario(applicationMachine, {
    name: "Reset during review, then save",
    input: {},
    services: [saves],
    steps: [
      { type: "event", event: { type: "SUBMIT" } },
      { type: "event", event: { type: "RESET" } },
      {
        type: "event",
        event: { type: "FIELD_CHANGED", field: "name", value: "Jordan Lee" },
      },
      {
        type: "event",
        event: {
          type: "FIELD_CHANGED",
          field: "email",
          value: "jordan@example.com",
        },
      },
      { type: "event", event: { type: "SUBMIT" } },
      { type: "event", event: { type: "SUBMIT" } },
      { type: "resolve", service: 0, outcome: 0 },
    ],
  })
  const graph = applicationMachine.getGraph()
  const config = { disruptionEvents: ["RESET"], endings: {} }
  const analysis = analyzeMachine(graph, config)
  const machine = buildExplorerMachine(
    {
      key: "application",
      name: "application",
      file: "src/application.machine.ts",
      dir: "",
      line: 1,
      stateCount: 0,
      scenarioCount: 0,
    },
    graph,
    [
      {
        file: "src/application.scenarios.ts",
        recording: await firstAttempt.record(),
      },
      {
        file: "src/application.scenarios.ts",
        recording: await failureThenRetry.record(),
      },
      {
        file: "src/application.scenarios.ts",
        recording: await resetThenSave.record(),
      },
    ],
    config,
  )
  const happy = analysis.paths.find((path) => path.name === "Happy path")!
  const recovery = analysis.paths.find(
    (path) => path.name === "Recover after saveDraft error",
  )!
  const resetPath = analysis.paths.find(
    (path) => path.name === "Recover after RESET in summary",
  )!
  const firstSubmit = graph.edges.find(
    (edge) =>
      edge.source === "application.editing" &&
      edge.event === "SUBMIT" &&
      edge.guard === "completeForm",
  )!
  const reviewSubmit = graph.edges.find(
    (edge) => edge.source === "application.review" && edge.event === "SUBMIT",
  )!
  const saveDone = graph.edges.find(
    (edge) => edge.kind === "done" && edge.invocationId === "saveDraft",
  )!
  const reset = graph.edges.find((edge) => edge.event === "RESET")!

  expect(analysis.paths.map((path) => path.name)).toEqual([
    "Happy path",
    "Recover after saveDraft error",
    "Recover after RESET in summary",
  ])
  expect(analysis.paths).toHaveLength(3)
  expect(happy.edgeIds).toEqual([firstSubmit.id, reviewSubmit.id, saveDone.id])
  expect(resetPath.edgeIds).toContain(reset.id)
  expect(
    analysis.disruptions.find((item) => item.edgeId === reset.id)?.from,
  ).toBe("application.review.summary")
  expect(
    machine.scenarios.find(
      (scenario) => scenario.name === "Save on first attempt",
    )?.covers,
  ).toContain(happy.id)
  expect(
    machine.scenarios.find((scenario) => scenario.name === "Failure then retry")
      ?.covers,
  ).toContain(recovery.id)
  expect(resetPath.mayRepeat).toBe(true)
  expect(
    machine.scenarios.find(
      (scenario) => scenario.name === "Reset during review, then save",
    )?.covers,
  ).toContain(resetPath.id)
})
