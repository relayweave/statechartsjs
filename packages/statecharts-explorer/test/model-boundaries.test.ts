import { expect, it } from "vitest"
import { setup } from "@relayweave/statecharts"
import { defineScenario } from "@relayweave/statecharts/verification"
import {
  createExplorerProject,
  parseExplorerCatalog,
  parseExplorerMachine,
} from "../src/index.js"

it("rejects malformed catalog and machine data with field paths", () => {
  expect(() => parseExplorerCatalog({ version: 2 })).toThrow("catalog.version")
  expect(() =>
    parseExplorerMachine({ version: 1, graph: { version: 2 } }),
  ).toThrow("machine.entry")
})

it("associates scenarios by machine identity and reports orphan modules", async () => {
  const machine = setup({
    types: {} as { events: { type: "GO" } },
  }).createMachine({
    id: "flow",
    initial: "ready",
    states: { ready: { on: { GO: "done" } }, done: { type: "final" } },
  })
  const scenario = defineScenario(machine, {
    name: "go",
    steps: [{ type: "event", event: { type: "GO" } }],
  })
  const project = createExplorerProject(
    [
      {
        file: "src/flow.machine.ts",
        dir: "",
        kind: "machine",
        source: "export const flow = 1",
        exports: { flow: machine },
      },
      {
        file: "src/other.machine.ts",
        dir: "",
        kind: "machine",
        exports: {
          other: setup({
            types: {} as { events: { type: "WAIT" } },
          }).createMachine({
            id: "flow",
            initial: "waiting",
            states: { waiting: {} },
          }),
        },
      },
      {
        file: "src/flow.scenarios.ts",
        dir: "",
        kind: "scenarios",
        exports: { default: scenario },
      },
      {
        file: "src/orphan.scenarios.ts",
        dir: "",
        kind: "scenarios",
        error: { message: "failed to load" },
      },
    ],
    { root: "src", pattern: "src/**/*.machine.ts" },
  )
  const explorerMachine = await project.machine("flow")

  expect(
    project.catalog.machines.find((entry) => entry.key === "flow")
      ?.scenarioCount,
  ).toBe(1)
  expect(project.catalog.machines.map((entry) => entry.key)).toEqual([
    "flow",
    "flow~2",
  ])
  expect(explorerMachine.scenarios[0]?.name).toBe("go")
  expect(project.catalog.scenarioErrors).toEqual([
    { file: "src/orphan.scenarios.ts", message: "failed to load" },
  ])
})
