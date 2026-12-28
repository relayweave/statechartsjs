import { expect, it } from "vitest"
import { createMachine, fromPromise, setup } from "@relayweave/statecharts"
import {
  defineScenario,
  serviceCases,
} from "@relayweave/statecharts/verification"
import { buildExplorerMachine, type ExplorerMachine } from "../src/index.js"
import { frameAt } from "../src/motion/frame.js"
import { exploreTreeOps, pathOps, scenarioOps } from "../src/motion/ops.js"
import { createMotionScene, type MotionScene } from "../src/motion/scene.js"
import {
  buildSequentialTimeline,
  buildTimeline,
  type TimelineOptions,
} from "../src/motion/timeline.js"
import { layoutGraph } from "../src/ui/graph-layout.js"

const save = fromPromise<{ readonly receipt: string }, void>(() =>
  Promise.resolve({ receipt: "r-1" }),
)
const flow = setup<{
  events: { type: "SUBMIT" } | { type: "RETRY" } | { type: "RESET" }
}>()({
  actors: { save },
}).createMachine({
  id: "flow",
  initial: "draft",
  on: { RESET: ".draft" },
  states: {
    draft: { on: { SUBMIT: "saving" } },
    saving: {
      invoke: { id: "save", src: "save", onDone: "done", onError: "failed" },
    },
    failed: { on: { RETRY: "saving" } },
    done: { type: "final" },
  },
})
const release = createMachine({
  id: "release",
  type: "parallel",
  states: {
    quality: {
      initial: "idle",
      states: {
        idle: { on: { RUN_CHECKS: "running" } },
        running: { on: { RUN_CHECKS: "passed" } },
        passed: { type: "final" },
      },
    },
    approval: {
      initial: "pending",
      states: {
        pending: { on: { RUN_CHECKS: "approved" } },
        approved: { type: "final" },
      },
    },
  },
})

async function scene(machine: ExplorerMachine): Promise<MotionScene> {
  return createMotionScene(
    machine.graph,
    machine.analysis,
    await layoutGraph(machine.graph, { nodeSizing: "explorer" }),
  )
}

function travelOptions(motion: MotionScene): TimelineOptions {
  return {
    speed: 0.2,
    minMoveMs: 220,
    maxMoveMs: 1600,
    finals: motion.finals,
    resting: motion.resting,
    tailMs: 1200,
  }
}

const entry = (key: string) => ({
  key,
  name: key,
  file: `src/${key}.machine.ts`,
  dir: "",
  line: 1,
  stateCount: 0,
  scenarioCount: 0,
})

it("replays a recorded failure and retry on the drawn routes with service dwells", async () => {
  const saves = serviceCases(save, {
    resolve: [{ receipt: "r-1" }],
    reject: [{ message: "offline" }],
  })
  const recording = await defineScenario(flow, {
    name: "Failure then retry",
    services: [saves],
    steps: [
      { type: "event", event: { type: "SUBMIT" } },
      { type: "reject", service: 0, outcome: 0 },
      { type: "event", event: { type: "RETRY" } },
      { type: "resolve", service: 1, outcome: 0 },
    ],
  }).record()
  const machine = buildExplorerMachine(entry("flow"), flow.getGraph(), [
    { file: "src/flow.scenarios.ts", recording },
  ])
  const motion = await scene(machine)
  const scenario = machine.scenarios[0]!
  const timeline = buildTimeline(
    scenarioOps(scenario, motion),
    travelOptions(motion),
  )
  const real = timeline.moves.filter((move) => !move.pseudo)

  expect(real.map((move) => move.label)).toEqual([
    "SUBMIT",
    "relayweave.error.actor.save",
    "RETRY",
    "relayweave.done.actor.save",
  ])
  expect(real.map((move) => move.disruption)).toEqual([
    false,
    true,
    false,
    false,
  ])
  expect(real[1]!.points).toEqual(motion.route(real[1]!.edgeId, "flow.failed"))
  expect(
    timeline.dwells
      .filter((dwell) => dwell.kind === "service")
      .map((dwell) => dwell.caption),
  ).toEqual(["invoking · save", "invoking · save"])
  expect(timeline.groups.map((group) => group.id)).toEqual([0, 1, 2, 3, 4])
  timeline.groups.slice(1).forEach((group, index) => {
    expect(group.t0).toBe(timeline.groups[index]!.t1)
  })
  expect(timeline.arrivals.at(-1)).toMatchObject({
    node: "flow.done",
    final: true,
  })
  expect([
    ...frameAt(timeline, timeline.totalMs, {
      parents: motion.parents,
      finalTones: motion.finalTones,
      keepTrail: true,
      bursts: false,
      reduced: false,
    }).active,
  ]).toEqual(["flow.done", "flow"])
})

it("moves both parallel regions at once and keeps the untouched region active", async () => {
  const recording = await defineScenario(release, {
    name: "Checks pass while approval lands",
    steps: [
      { type: "event", event: { type: "RUN_CHECKS" } },
      { type: "event", event: { type: "RUN_CHECKS" } },
    ],
  }).record()
  const machine = buildExplorerMachine(entry("release"), release.getGraph(), [
    { file: "src/release.scenarios.ts", recording },
  ])
  const motion = await scene(machine)
  const timeline = buildTimeline(
    scenarioOps(machine.scenarios[0]!, motion),
    travelOptions(motion),
  )
  const starts = timeline.moves.filter((move) => move.pseudo)
  const firstStep = timeline.moves.filter(
    (move) => !move.pseudo && move.t0 < timeline.groups[2]!.t0,
  )
  const options = {
    parents: motion.parents,
    finalTones: motion.finalTones,
    keepTrail: true,
    bursts: false,
    reduced: false,
  }

  expect(starts.map((move) => move.to)).toEqual([
    "release.quality.idle",
    "release.approval.pending",
  ])
  expect(starts[0]!.t0).toBe(starts[1]!.t0)
  expect(firstStep.map((move) => move.to)).toEqual([
    "release.quality.running",
    "release.approval.approved",
  ])
  expect(firstStep[0]!.t0).toBe(firstStep[1]!.t0)
  expect(
    frameAt(timeline, timeline.groups[1]!.t1 - 1, options).tokens,
  ).toHaveLength(2)

  const end = frameAt(timeline, timeline.totalMs, options).active

  expect(end.has("release.quality.passed")).toBe(true)
  expect(end.has("release.approval.approved")).toBe(true)
})

it("forks every path from the shared prefix, stops loops and reaches each ending", async () => {
  const machine = buildExplorerMachine(entry("flow"), flow.getGraph(), [], {
    disruptionEvents: ["RESET"],
    endings: {},
  })
  const motion = await scene(machine)
  const timeline = buildTimeline(
    exploreTreeOps(machine.analysis.paths, motion),
    {
      speed: 0.26,
      minMoveMs: 220,
      maxMoveMs: 1200,
      finals: motion.finals,
      resting: motion.resting,
      tailMs: 1800,
    },
  )
  const retry = machine.graph.edges.find((edge) => edge.event === "RETRY")!
  const reset = machine.graph.edges.find((edge) => edge.event === "RESET")!

  expect(machine.analysis.paths.map((path) => path.name)).toEqual([
    "Happy path",
    "Recover after save error",
    "Recover after RESET in saving",
  ])
  expect(timeline.loops.map((loop) => loop.node).toSorted()).toEqual([
    "flow.draft",
    "flow.saving",
  ])
  expect(
    timeline.moves
      .filter((move) => move.loop)
      .map((move) => move.edgeId)
      .toSorted(),
  ).toEqual([reset.id, retry.id].toSorted())
  expect(timeline.endings.map((ending) => ending.node)).toEqual(["flow.done"])
  expect(
    new Set(
      timeline.moves
        .filter((move) => move.edgeId === "start")
        .map((move) => move.t0),
    ).size,
  ).toBe(1)

  const sequential = buildSequentialTimeline(
    machine.analysis.paths.map((path) => pathOps(path, motion)),
    {
      speed: 0.26,
      minMoveMs: 220,
      maxMoveMs: 1200,
      finals: motion.finals,
      resting: motion.resting,
      tailMs: 1000,
      gapMs: 1000,
    },
  )

  expect(sequential.spans).toHaveLength(3)
  expect(sequential.endings.map((ending) => ending.tag)).toEqual([0, 1, 2])
  expect(
    sequential.moves
      .filter((move) => move.tag === 1 && !move.pseudo)
      .map((move) => move.label),
  ).toEqual([
    "SUBMIT",
    "relayweave.error.actor.save",
    "RETRY",
    "relayweave.done.actor.save",
  ])
})
