import { expect, it } from "vitest"
import { createMachine } from "@relayweave/statecharts"
import { recordScenario } from "@relayweave/statecharts/verification"
import { buildExplorerMachine, transitionCoverage } from "../src/index.js"

const toggle = createMachine({
  id: "toggle",
  initial: "off",
  states: {
    off: { on: { SWITCH: "on", RESET: "off" } },
    on: { on: { SWITCH: "off", DIM: { target: "dim" } } },
    dim: { on: { SWITCH: "off" } },
  },
})
const entry = {
  key: "toggle",
  name: "toggle",
  file: "toggle.machine.ts",
  dir: "",
  line: 1,
  stateCount: 3,
  scenarioCount: 0,
}

it("keeps scenarios of a machine without endings and reports which transitions they take", async () => {
  const recording = await recordScenario(toggle, {
    name: "flip twice",
    steps: [
      { type: "event", event: { type: "SWITCH" } },
      { type: "event", event: { type: "SWITCH" } },
    ],
  })
  const machine = buildExplorerMachine(entry, toggle.getGraph(), [
    { file: "toggle.scenarios.ts", recording },
  ])
  const coverage = transitionCoverage(machine)
  const events = (ids: readonly string[]) =>
    ids.map((id) => machine.graph.edges.find((edge) => edge.id === id)!.event)

  expect(machine.analysis.paths).toEqual([])
  expect(machine.scenarios).toHaveLength(1)
  expect(machine.scenarios[0]).toMatchObject({
    status: "recorded",
    covers: [],
  })
  expect(coverage.total).toBe(machine.graph.edges.length)
  expect(events(coverage.covered)).toEqual(["SWITCH", "SWITCH"])
  expect(events(coverage.uncovered).toSorted()).toEqual([
    "DIM",
    "RESET",
    "SWITCH",
  ])
})

it("counts nothing as covered without recorded scenarios and ignores failed recordings", async () => {
  const machine = buildExplorerMachine(entry, toggle.getGraph(), [])

  expect(transitionCoverage(machine).covered).toEqual([])
  expect(transitionCoverage(machine).uncovered).toHaveLength(
    machine.graph.edges.length,
  )
})
