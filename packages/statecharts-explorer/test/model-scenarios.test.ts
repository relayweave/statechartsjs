import { expect, it } from "vitest"
import { setup } from "@relayweave/statecharts"
import {
  recordScenario,
  serviceCases,
} from "@relayweave/statecharts/verification"
import { analyzeMachine, explorerScenario } from "../src/index.js"

it("groups recorded frames and covers paths by transition-edge subset", async () => {
  const machine = setup({
    types: {} as { events: { type: "SUBMIT" } },
  }).createMachine({
    id: "submission",
    initial: "draft",
    states: {
      draft: { on: { SUBMIT: "complete" } },
      complete: { type: "final" },
    },
  })
  const recording = await recordScenario(machine, {
    name: "submit",
    steps: [{ type: "event", event: { type: "SUBMIT" } }],
  })
  const graph = machine.getGraph()
  const analysis = analyzeMachine(graph)
  const scenario = explorerScenario(
    recording,
    "src/submission.scenarios.ts",
    graph,
    analysis,
    "submit",
  )

  expect(scenario.status).toBe("recorded")
  expect(scenario.steps[0]).toMatchObject({
    index: 0,
    kind: "start",
    label: "start",
  })
  expect(scenario.edgeIds).toEqual(analysis.paths[0]?.edgeIds)
  expect(scenario.covers).toContain(analysis.paths[0]?.id)
})

it("labels a service step by its source rather than its generated invocation id", async () => {
  const { fromPromise } = await import("@relayweave/statecharts")
  const save = fromPromise<string, void>(async () => "ok")
  const machine = setup({
    types: {} as { events: { type: "SAVE" } },
    actors: { save },
  }).createMachine({
    id: "saver",
    initial: "idle",
    states: {
      idle: { on: { SAVE: "saving" } },
      saving: { invoke: { src: "save", onDone: "idle" } },
    },
  })
  const graph = machine.getGraph()
  const recording = await recordScenario(machine, {
    name: "save",
    services: [serviceCases(save, { resolve: ["ok"] })],
    steps: [
      { type: "event", event: { type: "SAVE" } },
      { type: "resolve", service: 0, outcome: 0 },
    ],
  })
  const scenario = explorerScenario(
    recording,
    "saver.scenarios.ts",
    graph,
    analyzeMachine(graph),
    "save",
  )

  expect(scenario.steps.at(-1)?.label).toBe("resolve save")
})

it("flags an event step that no transition handled", async () => {
  const machine = setup({
    types: {} as { events: { type: "SUBMIT" | "LOGOUT" } },
  }).createMachine({
    id: "session",
    initial: "out",
    states: {
      out: { on: { SUBMIT: "in" } },
      in: { type: "final" },
    },
  })
  const recording = await recordScenario(machine, {
    name: "typo",
    steps: [
      { type: "event", event: { type: "LOGOUT" } },
      { type: "event", event: { type: "SUBMIT" } },
    ],
  })
  const graph = machine.getGraph()
  const scenario = explorerScenario(
    recording,
    "src/session.scenarios.ts",
    graph,
    analyzeMachine(graph),
    "typo",
  )

  expect(scenario.steps.map((step) => step.ignored === true)).toEqual([
    false,
    true,
    false,
  ])
})

it("attributes an ignored step to the scenario's own event, not to events the machine raises", async () => {
  const { raise } = await import("@relayweave/statecharts")
  const machine = setup({
    types: {} as { events: { type: "GO" | "INTERNAL" | "TYPO" } },
  }).createMachine({
    id: "raiser",
    initial: "a",
    states: {
      a: { on: { GO: { target: "b", actions: raise({ type: "INTERNAL" }) } } },
      b: {},
    },
  })
  const recording = await recordScenario(machine, {
    name: "go",
    steps: [
      { type: "event", event: { type: "GO" } },
      { type: "event", event: { type: "TYPO" } },
    ],
  })
  const graph = machine.getGraph()
  const scenario = explorerScenario(
    recording,
    "src/raiser.scenarios.ts",
    graph,
    analyzeMachine(graph),
    "go",
  )

  expect(scenario.steps.map((step) => step.ignored === true)).toEqual([
    false,
    false,
    true,
  ])
})
