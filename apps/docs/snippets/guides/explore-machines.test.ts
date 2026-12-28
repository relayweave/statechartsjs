import { expect, test } from "vitest"
import {
  acceptedFirstTry,
  applicationMachine,
  retryAfterFailure,
  submitApplication,
} from "./explore-machines"
import scenarios from "./explore-machines"
import {
  analyzeMachine,
  buildExplorerMachine,
  transitionCoverage,
} from "@relayweave/statecharts-explorer"

test("the scenario records on controlled services without running the real one", async () => {
  const recording = await acceptedFirstTry.record()

  expect(recording.status).toBe("recorded")
  expect(recording.machineId).toBe("application")
  const last = recording.frames.at(-1)!

  expect(last.snapshot.value).toBe("accepted")
  expect(last.snapshot.status).toBe("done")
  expect(last.snapshot.context).toEqual({
    email: "ada@example.com",
    receipt: "r-1", // the declared case, not the real "receipt-<email>"
    error: "",
  })
})

test("service indexes count invocations in order, including repeated ones", async () => {
  const recording = await retryAfterFailure.record()

  expect(recording.status).toBe("recorded")
  const values = recording.frames.map((frame) => frame.snapshot.value)

  expect(values).toEqual(
    expect.arrayContaining(["submitting", "failed", "accepted"]),
  )
  expect(recording.frames.at(-1)!.snapshot.value).toBe("accepted")
})

test("a step that does not match returns a failed recording instead of throwing", async () => {
  const { defineScenario } =
    await import("@relayweave/statecharts/verification")
  const broken = defineScenario(applicationMachine, {
    name: "Resolve with no service running",
    steps: [{ type: "resolve", service: 0, outcome: 0 }],
  })
  const recording = await broken.record()

  expect(recording.status).toBe("failed")
  expect(typeof recording.error).toBe("string")
})

test("the default export is an array of scenario definitions", () => {
  expect(scenarios).toHaveLength(2)
  expect(scenarios.every((s) => s.machine === applicationMachine)).toBe(true)
  expect(submitApplication).toBeDefined()
})

test("routes are representative, and coverage shows the transitions scenarios take", async () => {
  const graph = applicationMachine.getGraph()
  const analysis = analyzeMachine(graph)
  const recording = await acceptedFirstTry.record()
  const machine = buildExplorerMachine(
    {
      key: "application",
      name: "application",
      file: "src/application.machine.ts",
      dir: "",
      line: 1,
      stateCount: 4,
      scenarioCount: 0,
    },
    graph,
    [{ file: "src/application.scenarios.ts", recording }],
  )
  const coverage = transitionCoverage(machine)
  const events = (ids: readonly string[]) =>
    ids.map((id) => graph.edges.find((edge) => edge.id === id)!.event)

  // One route per ending and disruption, however many other paths exist.
  expect(analysis.paths.length).toBeLessThan(graph.edges.length)
  expect(events(coverage.covered)).toEqual(
    expect.arrayContaining(["SET_EMAIL", "SUBMIT"]),
  )
  // RESET is declared on the machine but no recorded scenario takes it.
  expect(events(coverage.uncovered)).toContain("RESET")
  expect(coverage.covered.length + coverage.uncovered.length).toBe(
    coverage.total,
  )
})

test("a machine with no ending still plays its scenarios", async () => {
  const { editorMachine } = await import("../concepts/hierarchy-and-parallel")
  const { defineScenario } =
    await import("@relayweave/statecharts/verification")
  const recording = await defineScenario(editorMachine, {
    name: "Edit",
    steps: [{ type: "event", event: { type: "EDIT" } }],
  }).record()
  const machine = buildExplorerMachine(
    {
      key: "editor",
      name: "editor",
      file: "src/editor.machine.ts",
      dir: "",
      line: 1,
      stateCount: 6,
      scenarioCount: 0,
    },
    editorMachine.getGraph(),
    [{ file: "src/editor.scenarios.ts", recording }],
  )

  expect(machine.analysis.endings).toEqual([])
  expect(machine.analysis.paths).toEqual([])
  expect(machine.scenarios.map((item) => item.status)).toEqual(["recorded"])
  expect(machine.scenarios[0]?.steps.at(-1)?.edgeIds.length).toBeGreaterThan(0)
})
