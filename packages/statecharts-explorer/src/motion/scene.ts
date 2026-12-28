import type { GraphEdge, GraphModel, GraphNode } from "@relayweave/statecharts"
import type { EdgeKind, MachineAnalysis } from "../model/types.js"
import type { GraphLayout } from "../ui/graph-layout.js"
import type { Box, XY } from "./geometry.js"

export type EndingRingTone = "success" | "failure" | "neutral"

/** The laid-out graph as the motion builders see it. */
export interface MotionScene {
  readonly rootId: string
  readonly nodes: ReadonlyMap<string, GraphNode>
  readonly edges: ReadonlyMap<string, GraphEdge>
  readonly parents: ReadonlyMap<string, string | undefined>
  /** States that can be active: leaves other than history pseudostates. */
  readonly resting: ReadonlySet<string>
  readonly finals: ReadonlySet<string>
  readonly finalTones: ReadonlyMap<string, EndingRingTone>
  readonly edgeKinds: Readonly<Record<string, EdgeKind>>
  /** Leaves entered at start, in document order. */
  readonly initial: readonly string[]
  /** Centre of the START marker's dot. */
  readonly start: XY
  box(stateId: string): Box | undefined
  /** The drawn route of `edgeId` towards `targetId`, if the layout routes it. */
  route(edgeId: string, targetId: string): readonly XY[] | undefined
}

/** Offset of the START marker's dot from the first initial leaf's left edge. */
export const startMarkerOffset = 48

export function initialLeaves(graph: GraphModel): string[] {
  const children = new Map<string, GraphNode[]>()

  for (const node of graph.nodes)
    if (node.parent !== undefined)
      children.set(node.parent, [...(children.get(node.parent) ?? []), node])
  const root = graph.nodes.find((node) => node.id === graph.id)

  if (!root) return []
  const enter = (node: GraphNode): string[] => {
    const nested = (children.get(node.id) ?? []).filter(
      (child) => child.type !== "history",
    )

    if (nested.length === 0) return [node.id]

    if (node.type === "parallel") return nested.flatMap(enter)
    const first = nested.find((child) => child.key === node.initial)

    return first ? enter(first) : []
  }

  return enter(root)
}

export function createMotionScene(
  graph: GraphModel,
  analysis: MachineAnalysis,
  layout: GraphLayout,
): MotionScene {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]))
  const parents = new Map(graph.nodes.map((node) => [node.id, node.parent]))
  const containers = new Set(
    graph.nodes.flatMap((node) =>
      node.parent === undefined ? [] : [node.parent],
    ),
  )
  const resting = new Set(
    graph.nodes
      .filter((node) => !containers.has(node.id) && node.type !== "history")
      .map((node) => node.id),
  )
  const finals = new Set(
    graph.nodes.filter((node) => node.type === "final").map((node) => node.id),
  )
  const endingTone = new Map(
    analysis.endings.map((ending) => [ending.id, ending.tone]),
  )
  const finalTones = new Map<string, EndingRingTone>()

  for (const id of finals) {
    let current: string | undefined = id

    while (current !== undefined && !endingTone.has(current))
      current = parents.get(current)
    finalTones.set(
      id,
      current === undefined ? "neutral" : endingTone.get(current)!,
    )
  }

  const boxes = new Map<string, Box>(
    layout.nodes.map((state) => [
      state.id,
      {
        x: state.absolute.x,
        y: state.absolute.y,
        width: state.width,
        height: state.height,
      },
    ]),
  )
  const routes = new Map<string, readonly XY[]>(
    layout.edges.map((route) => [
      `${route.transition.id}\u0000${route.targetId}`,
      route.points,
    ]),
  )
  const initial = initialLeaves(graph)
  const first = initial[0] === undefined ? undefined : boxes.get(initial[0])

  return {
    rootId: graph.id,
    nodes,
    edges: new Map(graph.edges.map((edge) => [edge.id, edge])),
    parents,
    resting,
    finals,
    finalTones,
    edgeKinds: analysis.edgeKinds,
    initial,
    start: first
      ? { x: first.x - startMarkerOffset, y: first.y + first.height / 2 }
      : { x: 0, y: 0 },
    box: (stateId) => boxes.get(stateId),
    route: (edgeId, targetId) => routes.get(`${edgeId}\u0000${targetId}`),
  }
}
