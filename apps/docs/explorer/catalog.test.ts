import { expect, test } from "vitest"
import { transitionCoverage } from "@relayweave/statecharts-explorer"
import { createDocsExplorerProject, createDocsExplorerSource } from "./catalog"

test("every documentation machine loads into the explorer without errors", () => {
  const { catalog } = createDocsExplorerProject()
  const entries = catalog.machines

  expect(entries.map((entry) => entry.key).toSorted()).toEqual([
    "editor",
    "note",
    "order",
    "reader",
    "release",
    "retry",
    "review",
  ])
  expect(entries.filter((entry) => entry.error)).toEqual([])
  expect(catalog.scenarioErrors ?? []).toEqual([])
})

test("every machine has scenarios, and each records on the real engine", async () => {
  const project = createDocsExplorerProject()

  for (const entry of project.catalog.machines) {
    const machine = await project.machine(entry.key)

    expect({
      machine: entry.key,
      scenarios: machine.scenarios.length > 0,
    }).toEqual({ machine: entry.key, scenarios: true })

    for (const scenario of machine.scenarios) {
      expect({
        machine: entry.key,
        scenario: scenario.name,
        status: scenario.status,
        error: scenario.error,
      }).toEqual({
        machine: entry.key,
        scenario: scenario.name,
        status: "recorded",
        error: undefined,
      })
    }
  }
})

test("machines without an ending are not reported as ending in a phantom state", async () => {
  const project = createDocsExplorerProject()

  for (const key of ["editor", "note", "reader"]) {
    const machine = await project.machine(key)

    expect({ key, endings: machine.analysis.endings }).toEqual({
      key,
      endings: [],
    })
    expect(machine.analysis.paths).toEqual([])
  }
})

test("a scenario that retries a failed save takes the failure and retry transitions", async () => {
  const note = await createDocsExplorerProject().machine("note")
  const retry = note.scenarios.find((item) => item.name.startsWith("Retry"))!
  const events = retry.steps.flatMap((step) => step.edgeIds)
  const taken = note.graph.edges.filter((edge) => events.includes(edge.id))

  expect(taken.map((edge) => edge.kind)).toContain("error")
  expect(taken.map((edge) => edge.event)).toContain("RETRY")
})

test("the source of each catalogued machine is served with its export line", () => {
  const project = createDocsExplorerProject()

  for (const entry of project.catalog.machines) {
    const found = project.source(entry.key)

    expect(found?.file).toBe(entry.file)
    expect(found?.text.split("\n")[found!.line - 1]).toContain("export const")
  }

  expect(project.source("nope")).toBeUndefined()
})

test("the note scenarios take every transition of the machine", async () => {
  const note = await createDocsExplorerProject().machine("note")

  expect(transitionCoverage(note).uncovered).toEqual([])
})

test("the hosted explorer links back to the docs and names the local command", async () => {
  const source = createDocsExplorerSource()
  const session = await source.loadSession(new AbortController().signal)

  expect(source.links?.map((link) => link.href)).toEqual([
    "/docs",
    "/docs/guides/explore-machines",
    "/docs/reference/cli",
  ])
  expect(source.cliDocsHref).toBe("/docs/reference/cli")
  expect(session.command).toBe("npx statecharts visualize")
})
