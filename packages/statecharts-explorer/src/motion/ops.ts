import type { GraphEdge } from "@relayweave/statecharts"
import type {
  ExplorerScenario,
  PathFlow,
  ScenarioStep,
} from "../model/types.js"
import { connect, elbow, leftCenter } from "./geometry.js"
import type { MotionScene } from "./scene.js"
import type { DwellOp, EndOp, MotionOp, MoveOp } from "./timeline.js"

/** Display durations; recorded virtual time is compressed into `minDwellMs…maxDwellMs`. */
export interface DwellTiming {
  readonly idleMs: number
  readonly serviceMs: number
  readonly minDwellMs: number
  readonly maxDwellMs: number
}
export const travelTiming: DwellTiming = {
  idleMs: 400,
  serviceMs: 900,
  minDwellMs: 300,
  maxDwellMs: 1800,
}
export const exploreTiming: DwellTiming = {
  idleMs: 250,
  serviceMs: 550,
  minDwellMs: 300,
  maxDwellMs: 1100,
}

const clamp = (value: number, timing: DwellTiming) =>
  Math.min(timing.maxDwellMs, Math.max(timing.minDwellMs, value))

export function humanDelay(ms: number): string {
  return ms >= 1000 ? `${ms / 1000}s` : `${ms}ms`
}

/** Full event name: `SUBMIT`, `relayweave.error.actor.saveDraft`, `after 2000ms`. */
export function eventName(edge: GraphEdge): string {
  if (edge.kind === "after") return `after ${edge.delay ?? "?"}ms`

  return edge.kind === "always" ? "always" : edge.event
}

function key(scene: MotionScene, id: string): string {
  return scene.nodes.get(id)?.key ?? id
}

function within(scene: MotionScene, id: string, ancestor: string): boolean {
  let current: string | undefined = id

  while (current !== undefined) {
    if (current === ancestor) return true
    current = scene.parents.get(current)
  }

  return false
}

function delayOf(edge: GraphEdge | undefined): number | undefined {
  return typeof edge?.delay === "number" ? edge.delay : undefined
}

/** START marker to each initial leaf: down the start gutter first, so the route never crosses a state. */
function startOps(scene: MotionScene, leaves: readonly string[]): MotionOp[] {
  const moves = leaves.flatMap((leaf): MoveOp[] => {
    const box = scene.box(leaf)

    if (!box) return []
    const end = leftCenter(box)
    const points =
      Math.abs(end.y - scene.start.y) < 0.5
        ? [scene.start, end]
        : [scene.start, { x: scene.start.x, y: end.y }, end]

    return [
      {
        move: "start",
        to: leaf,
        points,
        label: "start",
        detail: `start → ${key(scene, leaf)}`,
        pseudo: true,
      },
    ]
  })

  return moves.length > 1
    ? [{ fork: moves.map((move) => [move]), join: scene.rootId }]
    : moves
}

/** Moves for transitions fired together; parallel targets become a joined fork. */
function transitionOps(
  scene: MotionScene,
  edges: readonly GraphEdge[],
  exits: readonly string[],
  enters: readonly string[],
  loop = false,
): MotionOp[] {
  const branches: MoveOp[][] = []
  const claimed = new Set<string>()

  for (const edge of edges) {
    if (edge.forbidden || edge.targets.length === 0) continue
    const edgeExits = exits.filter(
      (leaf) => !claimed.has(leaf) && within(scene, leaf, edge.source),
    )
    const from = edgeExits[0] ?? edge.source
    const disruption = scene.edgeKinds[edge.id] === "disruption"

    for (const leaf of edgeExits) claimed.add(leaf)
    edge.targets.forEach((target, index) => {
      const fromBox = scene.box(from)
      const targetBox = scene.box(target)
      const points =
        scene.route(edge.id, target) ??
        (fromBox && targetBox ? connect(fromBox, targetBox) : undefined)

      if (!points) return
      const branch: MoveOp[] = [
        {
          move: edge.id,
          to: target,
          points,
          label: eventName(edge),
          detail: `${key(scene, from)} → ${key(scene, target)}`,
          exits: index === 0 ? edgeExits : [],
          disruption,
        },
      ]
      const node = scene.nodes.get(target)
      const scope =
        node?.type === "history" ? scene.parents.get(target) : target
      const end = points.at(-1)!

      for (const leaf of enters) {
        const box = scene.box(leaf)

        if (leaf === target || !box || scope === undefined) continue

        if (within(scene, leaf, scope))
          branch.push({
            move: `${edge.id}\u0000enter\u0000${leaf}`,
            to: leaf,
            points: elbow(end, leftCenter(box)),
            label: eventName(edge),
            detail: `enter ${key(scene, leaf)}`,
            pseudo: true,
            disruption,
          })
      }

      branches.push(branch)
    })
  }

  const first = branches[0]?.[0]

  if (!first) return []
  const unclaimed = exits.filter((leaf) => !claimed.has(leaf))

  if (unclaimed.length)
    branches[0]![0] = {
      ...first,
      exits: [...(first.exits ?? []), ...unclaimed],
    }

  if (loop)
    for (const branch of branches)
      branch[branch.length - 1] = { ...branch.at(-1)!, loop: true }

  return branches.length === 1
    ? branches[0]!
    : [{ fork: branches, join: scene.rootId }]
}

function edgeDwell(
  scene: MotionScene,
  edge: GraphEdge,
  timing: DwellTiming,
): DwellOp {
  if (edge.kind === "done" || edge.kind === "error")
    return {
      dwell: edge.source,
      ms: timing.serviceMs,
      kind: "service",
      caption: `invoking · ${edge.invocationId ?? key(scene, edge.source)}`,
      detail: `in ${key(scene, edge.source)}`,
    }

  if (edge.kind === "after") {
    const delay = delayOf(edge)

    return {
      dwell: edge.source,
      ms: clamp(delay ?? timing.maxDwellMs, timing),
      kind: "timer",
      ...(delay === undefined ? {} : { label: humanDelay(delay) }),
      caption: `waiting · ${eventName(edge)}`,
      detail: `in ${key(scene, edge.source)} · virtual clock`,
    }
  }

  return { dwell: edge.source, ms: timing.idleMs, kind: "idle" }
}

function scenarioDwell(
  scene: MotionScene,
  step: ScenarioStep,
  edges: readonly GraphEdge[],
  exits: readonly string[],
  elapsed: number,
): DwellOp | undefined {
  const edge = edges[0]
  const node = edge?.source ?? exits[0]

  if (node === undefined) return undefined

  if (step.kind === "service")
    return {
      dwell: node,
      ms: clamp(elapsed > 0 ? elapsed : travelTiming.serviceMs, travelTiming),
      kind: "service",
      caption: `invoking · ${edge?.invocationId ?? step.label.split(" ").at(-1)}`,
      detail: `in ${key(scene, node)} · recorded outcome`,
    }

  if (step.kind === "timer") {
    const delay = delayOf(edge) ?? elapsed

    return {
      dwell: node,
      ms: clamp(delay, travelTiming),
      kind: "timer",
      label: humanDelay(delay),
      caption: `waiting · ${step.label}`,
      detail: `in ${key(scene, node)} · virtual clock`,
    }
  }

  const moves = edges.some((item) => !item.forbidden && item.targets.length > 0)

  return {
    dwell: exits[0] ?? node,
    ms: travelTiming.idleMs,
    kind: "idle",
    ...(moves
      ? {}
      : {
          caption: step.label,
          detail: `handled in ${key(scene, node)} · no transition`,
        }),
  }
}

/** Ops for a recorded scenario: one group per recorded step. */
export function scenarioOps(
  scenario: ExplorerScenario,
  scene: MotionScene,
): MotionOp[] {
  let previous: string[] = []
  let previousTime = 0

  return scenario.steps.map((step, index): MotionOp => {
    const leaves = step.active.filter((id) => scene.resting.has(id))
    const exits = previous.filter((leaf) => !leaves.includes(leaf))
    const enters = leaves.filter((leaf) => !previous.includes(leaf))
    const edges = step.edgeIds.flatMap((id) => {
      const edge = scene.edges.get(id)

      return edge ? [edge] : []
    })
    const elapsed = step.time - previousTime
    const ops: MotionOp[] = []

    if (step.kind === "start") ops.push(...startOps(scene, enters))
    else {
      const dwell = scenarioDwell(scene, step, edges, exits, elapsed)

      if (dwell) ops.push(dwell)
      ops.push(...transitionOps(scene, edges, exits, enters))
    }

    previous = leaves
    previousTime = step.time

    return { group: index, ops }
  })
}

interface Segment {
  readonly key: string
  readonly ops: readonly MotionOp[]
}

function pathSegments(
  path: PathFlow,
  scene: MotionScene,
  timing: DwellTiming,
  stopAtLoop: boolean,
): { readonly segments: Segment[]; readonly end?: EndOp } {
  const visited = new Set(scene.initial)
  const segments: Segment[] = [
    { key: "start", ops: startOps(scene, scene.initial) },
  ]
  let last: GraphEdge | undefined

  for (const transition of path.transitions) {
    const edge = scene.edges.get(transition.edgeId)

    if (!edge) continue
    const loop =
      stopAtLoop && transition.enters.some((leaf) => visited.has(leaf))

    segments.push({
      key: `${edge.id}\u0000${transition.exits.join(",")}\u0000${transition.enters.join(",")}`,
      ops: [
        edgeDwell(scene, edge, timing),
        ...transitionOps(
          scene,
          [edge],
          transition.exits,
          transition.enters,
          loop,
        ),
      ],
    })

    if (loop) return { segments }

    for (const leaf of transition.enters) visited.add(leaf)
    last = edge
  }

  return {
    segments,
    end: { end: path.ending, via: last ? eventName(last) : "start" },
  }
}

/** One path from start to its ending, repeats included. */
export function pathOps(
  path: PathFlow,
  scene: MotionScene,
  timing: DwellTiming = exploreTiming,
): MotionOp[] {
  const { segments, end } = pathSegments(path, scene, timing, false)

  return [...segments.flatMap((segment) => segment.ops), ...(end ? [end] : [])]
}

interface Branch {
  readonly ops: readonly MotionOp[]
  readonly children: Map<string, Branch>
  readonly ends: Map<string, EndOp>
}

/**
 * Every path at once: paths share their common prefix and fork where they diverge. A branch that
 * re-enters a state already on its own route stops there as a loop.
 */
export function exploreTreeOps(
  paths: readonly PathFlow[],
  scene: MotionScene,
  timing: DwellTiming = exploreTiming,
): MotionOp[] {
  const root: Branch = { ops: [], children: new Map(), ends: new Map() }

  for (const path of paths) {
    const { segments, end } = pathSegments(path, scene, timing, true)
    let branch = root

    for (const segment of segments) {
      let child = branch.children.get(segment.key)

      if (!child) {
        child = { ops: segment.ops, children: new Map(), ends: new Map() }
        branch.children.set(segment.key, child)
      }

      branch = child
    }

    if (end) branch.ends.set(end.end, end)
  }

  const emit = (branch: Branch): MotionOp[] => {
    const ops = [...branch.ops, ...branch.ends.values()]
    const children = [...branch.children.values()].map(emit)

    if (children.length === 0) return ops

    return children.length === 1
      ? [...ops, ...children[0]!]
      : [...ops, { fork: children }]
  }

  return emit(root)
}
