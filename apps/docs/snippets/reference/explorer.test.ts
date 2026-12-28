import { createMachine, fromPromise, setup } from "@relayweave/statecharts"
import {
  defineScenario,
  serviceCases,
} from "@relayweave/statecharts/verification"
import {
  analyzeMachine,
  buildExplorerMachine,
  createExplorerProject,
  defaultViewState,
  formatViewState,
  highlightLines,
  locateState,
  locateTransition,
  parseExplorerCatalog,
  parseViewState,
  scenarioStub,
  transitionCoverage,
} from "@relayweave/statecharts-explorer"
import { expect, test } from "vitest"

const save = fromPromise(() => Promise.resolve(1))
const machine = createMachine({
  id: "form",
  initial: "editing",
  states: {
    editing: { on: { SUBMIT: "saving" } },
    saving: {
      invoke: { id: "save", src: save, onDone: "done", onError: "editing" },
    },
    done: { type: "final" },
  },
} as never)

test("view state round-trips through the URL query string", () => {
  const parsed = parseViewState(
    "?machine=form&tab=detours&layers=guards,parallel&focus=1&step=3&token=chip&trail=0",
  )

  expect(parsed).toEqual({
    machine: "form",
    tab: "detours",
    layers: {
      guards: true,
      disruptions: false,
      detours: false,
      parallel: true,
    },
    focus: true,
    step: 3,
    token: "chip",
    trail: false,
  })
  expect(parseViewState(formatViewState(parsed))).toEqual(parsed)
  expect(parseViewState("")).toEqual(defaultViewState)
  expect(parseViewState("?tab=nope&step=-1&token=x").tab).toBe("paths")
  expect(parseViewState("?step=-1")).not.toHaveProperty("step")
  expect(parseViewState("?layers=").layers).toEqual({
    guards: false,
    disruptions: false,
    detours: false,
    parallel: false,
  })
})

test("analysis derives paths, endings and disruptions without running code", () => {
  const analysis = analyzeMachine(machine.getGraph())

  expect(analysis.version).toBe(1)
  expect(analysis.initialStateIds).toEqual(["form.editing"])
  expect(analysis.endings).toEqual([
    { id: "form.done", label: "done", tone: "success" },
  ])
  expect(analysis.paths.map((path) => path.name)).toContain("Happy path")
  expect(analysis.truncated).toBe(false)

  const failing = analyzeMachine(machine.getGraph(), {
    disruptionEvents: [],
    endings: { done: "failure" },
  })

  expect(failing.endings[0]?.tone).toBe("failure")
})

test("a project catalogues exported machines and records scenarios on demand", async () => {
  const cases = serviceCases(save, { resolve: [1] })
  const scenario = defineScenario(
    machine as never,
    {
      name: "Save first try",
      services: [cases],
      steps: [
        { type: "event", event: { type: "SUBMIT" } },
        { type: "resolve", service: 0, outcome: 0 },
      ],
    } as never,
  )
  const project = createExplorerProject(
    [
      {
        file: "src/form.machine.ts",
        dir: "",
        kind: "machine",
        exports: { machine },
      },
      {
        file: "src/form.scenarios.ts",
        dir: "",
        kind: "scenarios",
        exports: { default: scenario },
      },
      { file: "src/empty.machine.ts", dir: "", kind: "machine", exports: {} },
    ],
    { root: "./src", pattern: "src/**/*.machine.ts" },
  )

  expect(
    project.catalog.machines.map((entry) => [entry.key, entry.scenarioCount]),
  ).toEqual([
    ["empty", 0],
    ["form", 1],
  ])
  expect(project.catalog.machines[0]?.error?.message).toBe(
    "No exported statechart machine was found.",
  )
  expect(project.locate("form")).toEqual({
    file: "src/form.machine.ts",
    line: 1,
  })
  await expect(project.machine("empty")).rejects.toThrow(
    "Machine empty could not be loaded: No exported statechart machine was found.",
  )
  await expect(project.machine("nope")).rejects.toThrow(
    "Unknown machine key: nope",
  )

  const loaded = await project.machine("form")

  expect(loaded.scenarios).toMatchObject([
    { id: "save-first-try", status: "recorded", virtualMs: 0 },
  ])
  expect(loaded.scenarios[0]?.covers.length).toBeGreaterThan(0)
  expect(
    parseExplorerCatalog(JSON.parse(JSON.stringify(project.catalog))),
  ).toEqual(project.catalog)
  expect(() =>
    parseExplorerCatalog({ ...project.catalog, version: 2 }),
  ).toThrow(new TypeError("catalog.version: expected 1"))

  const uncovered = loaded.analysis.paths.find(
    (path) => path.scenarios.length === 0,
  )
  const stub = scenarioStub(loaded, (uncovered ?? loaded.analysis.paths[0]!).id)

  expect(stub).toContain("export default defineScenario(")
  expect(() => scenarioStub(loaded, "missing")).toThrow(
    new RangeError("Unknown path: missing"),
  )
})

test("the scenarios tab and the code view round-trip through the URL", () => {
  const parsed = parseViewState("?machine=form&tab=scenarios&code=1")

  expect(parsed).toMatchObject({ tab: "scenarios", code: true })
  expect(parseViewState(formatViewState(parsed))).toEqual(parsed)
  expect(parseViewState("?code=0")).not.toHaveProperty("code")
  expect(formatViewState({ ...defaultViewState })).not.toContain("code")
})

test("a parallel root is an ending only when every region can finish", () => {
  const editor = createMachine({
    id: "editor",
    type: "parallel",
    states: {
      bold: { initial: "off", states: { off: { on: { B: "on" } }, on: {} } },
      italic: { initial: "off", states: { off: { on: { I: "on" } }, on: {} } },
    },
  })
  const analysis = analyzeMachine(editor.getGraph())

  expect(analysis.endings).toEqual([])
  expect(analysis.paths).toEqual([])
})

test("route conditions omit their kind and name inline guards", () => {
  const checked = setup({
    types: {} as { context: { ok: boolean }; events: { type: "GO" | "SEND" } },
    guards: { isOk: ({ context }) => context.ok },
  }).createMachine({
    id: "checked",
    context: { ok: true },
    initial: "a",
    states: {
      a: { on: { GO: { target: "b", guard: ({ context }) => context.ok } } },
      b: { on: { SEND: { target: "c", guard: "isOk" } } },
      c: { type: "final" },
    },
  })
  const conditions = analyzeMachine(checked.getGraph()).paths[0]!.conditions

  expect(conditions.map((item) => [item.kind, item.text])).toEqual([
    ["guard", "inline on GO"],
    ["event", "GO"],
    ["guard", "isOk"],
    ["event", "SEND"],
  ])
})

test("transition coverage and source lookup work without any route to an ending", async () => {
  const toggle = createMachine({
    id: "toggle",
    initial: "off",
    states: {
      off: { on: { FLIP: "on", RESET: "off" } },
      on: { on: { FLIP: "off" } },
    },
  })
  const text = `export const toggle = createMachine({
  id: "toggle",
  initial: "off",
  states: {
    off: { on: { FLIP: "on", RESET: "off" } },
    on: { on: { FLIP: "off" } },
  },
})
`
  const recording = await defineScenario(
    toggle as never,
    {
      name: "Flip twice",
      steps: [
        { type: "event", event: { type: "FLIP" } },
        { type: "event", event: { type: "FLIP" } },
      ],
    } as never,
  ).record()
  const graph = toggle.getGraph()
  const loaded = buildExplorerMachine(
    {
      key: "toggle",
      name: "toggle",
      file: "toggle.machine.ts",
      dir: "",
      line: 1,
      stateCount: 2,
      scenarioCount: 0,
    },
    graph,
    [{ file: "toggle.scenarios.ts", recording }],
  )
  const coverage = transitionCoverage(loaded)
  const eventOf = (id: string) => graph.edges.find((edge) => edge.id === id)!

  expect(loaded.analysis.paths).toEqual([])
  expect(loaded.scenarios[0]).toMatchObject({ status: "recorded", covers: [] })
  expect(coverage.total).toBe(3)
  expect(coverage.covered.map((id) => eventOf(id).event)).toEqual([
    "FLIP",
    "FLIP",
  ])
  expect(coverage.uncovered.map((id) => eventOf(id).event)).toEqual(["RESET"])

  const source = { file: "toggle.machine.ts", text, line: 1 }
  const off = graph.nodes.find((node) => node.key === "off")!

  expect(locateState(source, graph, off.id)).toEqual({ start: 5, end: 5 })
  expect(locateTransition(source, graph, coverage.uncovered[0]!)).toEqual({
    start: 5,
    end: 5,
  })
  expect(locateState(source, graph, "toggle.missing")).toEqual({
    start: 1,
    end: 1,
  })
  expect(
    highlightLines(text)
      .map((line) => line.map((token) => token.text).join(""))
      .join("\n"),
  ).toBe(text)
})

test("a project serves the source of catalogued machines only", () => {
  const project = createExplorerProject(
    [
      {
        file: "src/form.machine.ts",
        dir: "",
        kind: "machine",
        source: "// header\nexport const machine = createMachine({})\n",
        exports: { machine },
      },
    ],
    { root: "./src", pattern: "src/**/*.machine.ts" },
  )

  expect(project.source("form")).toMatchObject({
    file: "src/form.machine.ts",
    line: 2,
  })
  expect(project.source("src/form.machine.ts")).toBeUndefined()
})
