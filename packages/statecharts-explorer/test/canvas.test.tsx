// @vitest-environment jsdom
import { createMachine } from "@relayweave/statecharts"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { analyzeMachine, type ExplorerMachine } from "../src/index.js"
import { TimelineClock } from "../src/motion/clock.js"
import { exploreTreeOps } from "../src/motion/ops.js"
import { createMotionScene, type MotionScene } from "../src/motion/scene.js"
import { buildTimeline, type MotionOp } from "../src/motion/timeline.js"
import {
  ExplorerCanvas,
  type CanvasMotion,
  type ExplorerCanvasProps,
} from "../src/ui/canvas/ExplorerCanvas.js"
import { installFlowLayout } from "@relayweave/vitest-config/dom"
import { layoutGraph } from "../src/ui/graph-layout.js"

/** Lets React Flow's effects and microtasks settle inside `act`. */
const flush = () => act(async () => {})

beforeEach(installFlowLayout)
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function fixture(): ExplorerMachine {
  const graph = createMachine({
    id: "canvas-flow",
    initial: "work",
    states: {
      work: {
        initial: "idle",
        on: { CANCEL: "cancelled" },
        states: {
          idle: { on: { FAIL: "failed", COMPLETE: "complete" } },
          complete: { type: "final" },
          failed: { type: "final" },
        },
      },
      cancelled: { type: "final" },
    },
  }).getGraph()
  const analysis = analyzeMachine(graph, {
    disruptionEvents: ["FAIL"],
    endings: {},
  })

  return {
    version: 1,
    graph,
    analysis,
    scenarios: [],
    entry: {
      key: graph.id,
      name: graph.id,
      file: "src/canvas.machine.ts",
      dir: "",
      line: 1,
      stateCount: graph.nodes.length - 1,
      scenarioCount: 0,
    },
  }
}

const layers = {
  guards: true,
  disruptions: true,
  detours: true,
  parallel: true,
}

async function laidOut(machine: ExplorerMachine): Promise<{
  readonly base: Pick<
    ExplorerCanvasProps,
    | "machine"
    | "layout"
    | "scene"
    | "exploring"
    | "onExplore"
    | "onSelectState"
    | "onSelectPath"
    | "onLayersChange"
    | "onFocusChange"
  >
  readonly scene: MotionScene
}> {
  const layout = await layoutGraph(machine.graph, { nodeSizing: "explorer" })
  const scene = createMotionScene(machine.graph, machine.analysis, layout)

  return {
    base: {
      machine,
      layout,
      scene,
      exploring: false,
      onExplore: () => {},
      onSelectState: () => {},
      onSelectPath: () => {},
      onLayersChange: () => {},
      onFocusChange: () => {},
    },
    scene,
  }
}

function playing(
  ops: readonly MotionOp[],
  scene: MotionScene,
  kind: CanvasMotion["kind"] = "travel",
): CanvasMotion {
  const timeline = buildTimeline(ops, {
    speed: 0.2,
    minMoveMs: 220,
    maxMoveMs: 1600,
    finals: scene.finals,
    resting: scene.resting,
    tailMs: 1200,
  })
  const clock = new TimelineClock()

  clock.load(timeline.totalMs, [])

  return {
    clock,
    timeline,
    kind,
    tokenStyle: "comet",
    keepTrail: true,
    reduced: false,
  }
}

it("styles selected paths, toggles layers, focuses paths, and opens transition details", async () => {
  const machine = fixture()
  const { base } = await laidOut(machine)
  const selectedPath = machine.analysis.paths[0]!
  const onSelectPath = vi.fn<(id: string) => void>()
  let currentLayers = { ...layers }
  let stateId: string | null = null
  let focus = false
  const props = () => (
    <ExplorerCanvas
      {...base}
      pathId={selectedPath.id}
      stateId={stateId}
      layers={currentLayers}
      focus={focus}
      motion={null}
      onSelectState={(id) => {
        stateId = id
      }}
      onSelectPath={onSelectPath}
      onLayersChange={(next) => {
        currentLayers = next
      }}
      onFocusChange={(next) => {
        focus = next
      }}
    />
  )
  const view = render(props())

  await flush()
  expect(view.container.querySelector(".rx-state-node")).not.toBeNull()

  expect(
    view.container.querySelectorAll(".rx-state-node.is-path").length,
  ).toBeGreaterThan(0)
  await flush()
  expect(
    view.container.querySelectorAll(".rx-edge-label.is-path").length,
  ).toBeGreaterThan(0)
  expect(view.container.querySelector(".rx-start-node")).not.toBeNull()
  expect(view.container.querySelectorAll(".rx-end-tag").length).toBeGreaterThan(
    0,
  )
  expect(screen.getByText("START")).toBeTruthy()
  expect(screen.getAllByText("END").length).toBeGreaterThan(0)
  fireEvent.click(screen.getByRole("button", { name: "Disruptions" }))
  view.rerender(props())
  expect(
    screen
      .getByRole("button", { name: "Disruptions" })
      .getAttribute("aria-pressed"),
  ).toBe("false")
  expect(
    view.container.querySelectorAll(".rx-state-node.is-path.is-hidden"),
  ).toHaveLength(0)
  expect(
    view.container.querySelector(".rx-edge-label.is-path.is-dim"),
  ).toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "idle, atomic" }))
  view.rerender(props())
  await flush()
  expect(screen.getByLabelText("State idle")).toBeTruthy()
  expect(screen.getAllByText("CANCEL").length).toBeGreaterThan(0)
  expect(screen.getAllByText("FAIL").length).toBeGreaterThan(0)
  expect(
    view.container.querySelector(".rx-transition-row.is-disruption"),
  ).not.toBeNull()
  fireEvent.click(screen.getByRole("button", { name: selectedPath.name }))
  fireEvent.click(screen.getByRole("button", { name: "failed, final" }))
  view.rerender(props())
  await flush()
  expect(screen.getByLabelText("State failed")).toBeTruthy()
  expect(screen.getByText("Arrives from")).toBeTruthy()
  expect(onSelectPath).toHaveBeenCalledWith(selectedPath.id)

  stateId = null
  focus = true
  view.rerender(props())
  await flush()
  expect(
    view.container.querySelectorAll(".rx-state-node.is-dim").length,
  ).toBeGreaterThan(0)
})

it("lights both parallel regions and draws their trails while a timeline plays", async () => {
  const graph = createMachine({
    id: "parallel-canvas",
    initial: "work",
    states: {
      work: {
        type: "parallel",
        states: {
          left: { initial: "a", states: { a: {}, b: {} } },
          right: { initial: "c", states: { c: {}, d: {} } },
        },
      },
    },
  }).getGraph()
  const machine: ExplorerMachine = {
    ...fixture(),
    graph,
    analysis: analyzeMachine(graph),
    entry: { ...fixture().entry, key: graph.id, name: graph.id },
  }
  const { base, scene } = await laidOut(machine)
  const motion = playing(
    [
      {
        fork: scene.initial.map((leaf) => [
          {
            move: "start",
            to: leaf,
            points: [scene.start, { x: scene.box(leaf)!.x, y: scene.start.y }],
            label: "start",
            detail: "",
            pseudo: true,
          },
        ]),
        join: graph.id,
      },
    ],
    scene,
  )
  const view = render(
    <ExplorerCanvas
      {...base}
      pathId={null}
      stateId={null}
      layers={layers}
      focus={false}
      motion={motion}
    />,
  )

  act(() => motion.clock.seek(motion.timeline.endMs))
  await flush()
  expect(
    view.container.querySelectorAll(".rx-state-atomic.motion-active"),
  ).toHaveLength(2)
  expect(
    document.querySelectorAll(".rx-motion-trails path[stroke]"),
  ).toHaveLength(2)
  expect(screen.getByText("parallel-canvas.work.left.a")).toBeTruthy()
})

it("draws handlers into a state's own descendants on its container and lights them while taken", async () => {
  const graph = createMachine({
    id: "scoped",
    initial: "editing",
    on: { RESET: ".editing" },
    states: {
      editing: { on: { NEXT: "review" } },
      review: { on: { SAVE: "done" } },
      done: { type: "final" },
    },
  }).getGraph()
  const machine: ExplorerMachine = {
    ...fixture(),
    graph,
    analysis: analyzeMachine(graph, {
      disruptionEvents: ["RESET"],
      endings: {},
    }),
    entry: { ...fixture().entry, key: graph.id, name: graph.id },
  }
  const { base, scene } = await laidOut(machine)
  const reset = graph.edges.find((edge) => edge.event === "RESET")!
  const recovery = machine.analysis.paths.find((path) =>
    path.edgeIds.includes(reset.id),
  )!
  const motion = playing(
    [
      {
        move: reset.id,
        to: "scoped.editing",
        points: [
          { x: 0, y: 0 },
          { x: 200, y: 0 },
        ],
        label: "RESET",
        detail: "review → editing",
        disruption: true,
      },
    ],
    scene,
  )
  const props = (withMotion: boolean) => (
    <ExplorerCanvas
      {...base}
      pathId={recovery.id}
      stateId={null}
      layers={layers}
      focus={false}
      motion={withMotion ? motion : null}
    />
  )
  const view = render(props(false))
  const handler = () => {
    const row = view.container.querySelector(".rx-scoped-handler")

    expect(row).not.toBeNull()

    return row!
  }

  await flush()
  handler()
  expect(handler().textContent).toBe("RESET → editing")
  expect([...handler().classList]).toEqual(
    expect.arrayContaining(["is-disruption", "is-path"]),
  )

  view.rerender(props(true))
  act(() => motion.clock.seek(500))
  await flush()
  expect([...handler().classList]).toEqual(
    expect.arrayContaining(["is-disruption", "is-hot"]),
  )
  expect(handler().classList.contains("is-path")).toBe(false)
})

it("marks transitions and states no route to an ending needs once Explore finishes", async () => {
  const graph = createMachine({
    id: "explore-canvas",
    initial: "start",
    states: {
      start: { on: { GO: "done", PEEK: "side" } },
      side: { on: { BACK: "start" } },
      done: { type: "final" },
    },
  }).getGraph()
  const machine: ExplorerMachine = {
    ...fixture(),
    graph,
    analysis: analyzeMachine(graph),
    entry: { ...fixture().entry, key: graph.id, name: graph.id },
  }
  const { base, scene } = await laidOut(machine)
  const motion = playing(
    exploreTreeOps(machine.analysis.paths, scene),
    scene,
    "explore",
  )
  const view = render(
    <ExplorerCanvas
      {...base}
      pathId={null}
      stateId={null}
      layers={layers}
      focus={false}
      motion={motion}
      exploring
    />,
  )

  act(() => motion.clock.seek(motion.timeline.totalMs))
  await flush()
  expect(
    view.container.querySelectorAll(".rx-edge-label.is-unreached"),
  ).toHaveLength(2)
  expect(
    screen.getByRole("button", { name: "side, atomic" }).classList,
  ).toContain("is-never")
  expect(screen.getByText("never on a route to an ending")).toBeTruthy()
  expect(
    screen.getByRole("button", { name: "done, final" }).classList,
  ).toContain("motion-tone-success")
  expect(
    screen
      .getByRole("button", { name: "Explore" })
      .getAttribute("aria-pressed"),
  ).toBe("true")
})

it("highlights transitions no scenario takes until something plays", async () => {
  const machine = fixture()
  const { base } = await laidOut(machine)
  const taken = machine.graph.edges.find((edge) => edge.event === "COMPLETE")!
  const uncovered = new Set(
    machine.graph.edges
      .filter((edge) => edge.id !== taken.id)
      .map((edge) => edge.id),
  )
  const view = render(
    <ExplorerCanvas
      {...base}
      pathId={null}
      stateId={null}
      layers={layers}
      focus={false}
      motion={null}
      uncovered={uncovered}
    />,
  )

  await flush()
  const flagged = [
    ...view.container.querySelectorAll(".rx-edge-label.is-unreached"),
  ].map((label) => label.textContent)

  expect(flagged).toHaveLength(uncovered.size)
  expect(flagged.join(" ")).not.toContain("COMPLETE")
})
