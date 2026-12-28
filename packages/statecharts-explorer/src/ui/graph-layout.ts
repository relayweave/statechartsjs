import type { GraphEdge, GraphModel, GraphNode } from "@relayweave/statecharts"
import type {
  ELK,
  ElkNode,
  ElkPort,
  ElkEdgeSection as ElkSection,
  ElkExtendedEdge as ElkEdge,
} from "elkjs/lib/elk-api.js"
import { guardLabel } from "../model/guards.js"

export type Point = { readonly x: number; readonly y: number }

export type LayoutPort = {
  readonly id: string
  readonly type: "source" | "target"
  readonly side: "NORTH" | "EAST" | "SOUTH" | "WEST"
  readonly x: number
  readonly y: number
}

export type LayoutState = {
  readonly id: string
  readonly node: GraphNode
  readonly parentId?: string
  readonly position: Point
  readonly absolute: Point
  readonly width: number
  readonly height: number
  readonly headerHeight: number
  readonly ports: readonly LayoutPort[]
  readonly inlineTransitions: readonly GraphEdge[]
}

export type LayoutTransition = {
  readonly id: string
  readonly transition: GraphEdge
  readonly sourceId: string
  readonly targetId: string
  readonly targetIndex: number
  readonly sourceHandle: string
  readonly targetHandle: string
  readonly points: readonly Point[]
  readonly label?: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
}

export type GraphLayout = {
  readonly nodes: readonly LayoutState[]
  readonly edges: readonly LayoutTransition[]
  readonly width: number
  readonly height: number
}

export const graphMetrics = {
  nodeWidth: 240,
  headerHeight: 72,
  rowHeight: 24,
  maxInlineRows: 3,
  maxServiceRows: 2,
} as const

/** Explorer containers list targeted handlers into their own descendants in the header. */
export const explorerScopeMetrics = {
  headerHeight: 52,
  rowHeight: 22,
  maxRows: 4,
} as const

export function scopedHandlers(state: {
  readonly inlineTransitions: readonly GraphEdge[]
}): readonly GraphEdge[] {
  return state.inlineTransitions.filter(
    (edge) => !edge.forbidden && edge.targets.length > 0,
  )
}

function explorerHeaderHeight(inline: readonly GraphEdge[]): number {
  const rows = scopedHandlers({ inlineTransitions: inline }).length

  return (
    explorerScopeMetrics.headerHeight +
    (Math.min(rows, explorerScopeMetrics.maxRows) +
      (rows > explorerScopeMetrics.maxRows ? 1 : 0)) *
      explorerScopeMetrics.rowHeight
  )
}

/** Container holding the first initial leaf, where the explorer draws its START marker. */
function startLeafParent(
  root: GraphNode,
  children: ReadonlyMap<string, readonly GraphNode[]>,
): string | undefined {
  let node = root

  for (;;) {
    const nested = children.get(node.id) ?? []
    const next =
      node.type === "parallel"
        ? nested[0]
        : nested.find((child) => child.key === node.initial)

    if (!next) return undefined

    if ((children.get(next.id)?.length ?? 0) === 0) return node.id
    node = next
  }
}

const containerPadding = 24
const startMarkerGutter = 56
const minimumLeafHeight = 120
const edgeLabelHeight = 44
const edgeLabelMinWidth = 96
const edgeLabelMaxWidth = 220

const portConstraints = "org.eclipse.elk.portConstraints"
const portSide = "org.eclipse.elk.port.side"
const edgeRouting = "org.eclipse.elk.edgeRouting"
const hierarchyHandling = "org.eclipse.elk.hierarchyHandling"
const algorithm = "org.eclipse.elk.algorithm"
const direction = "org.eclipse.elk.direction"
const spacingNodeNode = "org.eclipse.elk.spacing.nodeNode"
const spacingEdgeNode = "org.eclipse.elk.spacing.edgeNode"
const spacingEdgeEdge = "org.eclipse.elk.spacing.edgeEdge"
const padding = "org.eclipse.elk.padding"
const edgeCoords = "org.eclipse.elk.json.edgeCoords"
const randomSeed = "org.eclipse.elk.randomSeed"

let enginePromise: Promise<ELK> | undefined

async function getElk(): Promise<ELK> {
  enginePromise ??= import("elkjs/lib/elk.bundled.js").then(
    (module) => new module.default(),
  )

  return enginePromise
}

function elkLabel(text: string) {
  const lines = text.split("\n")

  return {
    text,
    width: Math.min(
      edgeLabelMaxWidth,
      Math.max(edgeLabelMinWidth, ...lines.map((line) => line.length * 7 + 20)),
    ),
    height: Math.max(edgeLabelHeight, lines.length * 18 + 16),
  }
}

function headerHeight(node: GraphNode, inlineCount: number): number {
  const services = node.invokes.length

  return (
    graphMetrics.headerHeight +
    (Math.min(services, graphMetrics.maxServiceRows) +
      Math.min(inlineCount, graphMetrics.maxInlineRows) +
      (services > graphMetrics.maxServiceRows ||
      inlineCount > graphMetrics.maxInlineRows
        ? 1
        : 0)) *
      graphMetrics.rowHeight
  )
}

function isProperDescendant(
  candidate: string,
  ancestor: string,
  parents: ReadonlyMap<string, string | undefined>,
): boolean {
  let parent = parents.get(candidate)

  while (parent !== undefined) {
    if (parent === ancestor) return true
    parent = parents.get(parent)
  }

  return false
}

function routeId(edge: GraphEdge, targetIndex: number): string {
  return JSON.stringify([edge.id, targetIndex])
}

function finite(value: number | undefined, context: string): number {
  if (value === undefined || !Number.isFinite(value)) {
    throw new Error(`ELK returned missing or invalid ${context}.`)
  }

  return value
}

function routePoints(edge: ElkEdge, transitionId: string): Point[] {
  const sections = edge.sections ?? []

  if (sections.length === 0)
    throw new Error(`ELK omitted route sections for ${transitionId}.`)
  const byId = new Map(sections.map((section) => [section.id, section]))
  let section =
    sections.find(
      (candidate) => (candidate.incomingSections?.length ?? 0) === 0,
    ) ?? sections[0]
  const ordered: ElkSection[] = []
  const visited = new Set<ElkSection>()

  while (section && !visited.has(section)) {
    visited.add(section)
    ordered.push(section)
    const nextId = section.outgoingSections?.[0]

    if (nextId === undefined) break
    section = byId.get(nextId)
  }

  if (ordered.length !== sections.length)
    throw new Error(
      `ELK returned disconnected route sections for ${transitionId}.`,
    )
  const points: Point[] = []

  for (const part of ordered) {
    for (const point of [
      part.startPoint,
      ...(part.bendPoints ?? []),
      part.endPoint,
    ]) {
      const previous = points.at(-1)

      if (!previous || previous.x !== point.x || previous.y !== point.y)
        points.push(point)
    }
  }

  return points
}

export function transitionText(edge: GraphEdge): {
  event: string
  detail: readonly string[]
} {
  const event =
    edge.kind === "always"
      ? "always"
      : edge.kind === "after"
        ? `after ${edge.delay ?? "?"}`
        : edge.kind === "done"
          ? `done${edge.invocationId ? ` · ${edge.invocationId}` : ""}`
          : edge.kind === "error"
            ? `error · ${edge.invocationId ?? "state"}`
            : edge.event === "*"
              ? "wildcard *"
              : edge.event
  const detail: string[] = []

  if (edge.forbidden) detail.push("forbidden")

  if (edge.guard !== undefined) detail.push(`[${guardLabel(edge.guard)}]`)

  if (edge.order > 0) detail.push(`alternative #${edge.order + 1}`)

  if (edge.actions.length > 0)
    detail.push(`actions: ${edge.actions.join(", ")}`)

  if (edge.targets.includes(edge.source))
    detail.push(edge.reenter ? "reentry" : "self")

  return { event, detail }
}

export type GraphLayoutOptions = {
  readonly nodeSizing?: "workbench" | "explorer"
}

export async function layoutGraph(
  graph: GraphModel,
  options: GraphLayoutOptions = {},
): Promise<GraphLayout> {
  const explorerSizing = options.nodeSizing === "explorer"
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const parents = new Map(graph.nodes.map((node) => [node.id, node.parent]))
  const root = graph.nodes.find((node) => node.parent === undefined)

  if (!root) throw new Error("Compiled graph is missing its root node.")

  if (byId.size !== graph.nodes.length)
    throw new Error("Compiled graph contains duplicate state IDs.")

  const children = new Map<string, GraphNode[]>(
    graph.nodes.map((node) => [node.id, []]),
  )

  for (const node of graph.nodes) {
    if (node.id === root.id) continue
    const siblings =
      node.parent === undefined ? undefined : children.get(node.parent)

    if (!siblings)
      throw new Error(`Compiled state ${node.id} has a missing parent.`)
    siblings.push(node)
  }

  const startGutterParent = explorerSizing
    ? startLeafParent(root, children)
    : undefined

  const inlineByState = new Map<string, GraphEdge[]>(
    graph.nodes.map((node) => [node.id, []]),
  )
  let nextElkId = 0
  const nextElkIdValue = () => `relayweave-private-${nextElkId++}`
  const elkGraphId = nextElkIdValue()
  const elkNodeIds = new Map(
    graph.nodes.map((node) => [node.id, nextElkIdValue()]),
  )
  const elkEdgeIds = new Map<string, string>()
  const routed: { edge: GraphEdge; target: string; targetIndex: number }[] = []

  for (const edge of graph.edges) {
    if (!byId.has(edge.source))
      throw new Error(`Transition ${edge.id} has a missing source state.`)

    for (const target of edge.targets) {
      if (!byId.has(target))
        throw new Error(
          `Transition ${edge.id} has a missing target state ${target}.`,
        )
    }

    const allDescendants =
      edge.targets.length > 0 &&
      edge.targets.every((target) =>
        isProperDescendant(target, edge.source, parents),
      )

    if (edge.forbidden || edge.targets.length === 0 || allDescendants) {
      inlineByState.get(edge.source)?.push(edge)
      continue
    }

    edge.targets.forEach((target, targetIndex) =>
      routed.push({ edge, target, targetIndex }),
    )
  }

  const portForRoute = new Map<string, { source: string; target: string }>()
  const ports = new Map<string, ElkPort[]>()
  const portKinds = new Map<
    string,
    { type: "source" | "target"; side: "EAST" | "WEST" }
  >()

  for (const { edge, target, targetIndex } of routed) {
    const id = routeId(edge, targetIndex)
    const sourcePort = nextElkIdValue()
    const targetPort = nextElkIdValue()

    elkEdgeIds.set(id, nextElkIdValue())
    portForRoute.set(id, { source: sourcePort, target: targetPort })
    portKinds.set(sourcePort, { type: "source", side: "EAST" })
    const sourcePorts = ports.get(edge.source) ?? []

    sourcePorts.push({
      id: sourcePort,
      width: 0,
      height: 0,
      layoutOptions: { [portSide]: "EAST" },
    })
    ports.set(edge.source, sourcePorts)
    const targetPorts = ports.get(target) ?? []

    portKinds.set(targetPort, { type: "target", side: "WEST" })
    targetPorts.push({
      id: targetPort,
      width: 0,
      height: 0,
      layoutOptions: { [portSide]: "WEST" },
    })
    ports.set(target, targetPorts)
  }

  const nodeSizes = new Map<string, { width: number; height: number }>()

  for (const node of graph.nodes) {
    const inlineCount = inlineByState.get(node.id)?.length ?? 0
    const labelWidth = Math.min(
      260,
      Math.max(136, Math.min(node.key.length, 28) * 8 + 36),
    )
    const isHistory = node.type === "history"

    nodeSizes.set(node.id, {
      width: explorerSizing
        ? isHistory
          ? 24
          : labelWidth
        : graphMetrics.nodeWidth,
      height: explorerSizing
        ? isHistory
          ? 40
          : 76
        : Math.max(minimumLeafHeight, headerHeight(node, inlineCount) + 20),
    })
  }

  const buildNode = (node: GraphNode): ElkNode => {
    const size = nodeSizes.get(node.id)

    if (!size) throw new Error(`No measured size for state ${node.id}.`)
    const isContainer = (children.get(node.id)?.length ?? 0) > 0
    const statePorts = ports.get(node.id) ?? []
    const inlineCount = inlineByState.get(node.id)?.length ?? 0
    const header = explorerSizing
      ? explorerHeaderHeight(inlineByState.get(node.id) ?? [])
      : headerHeight(node, inlineCount)
    const initial =
      node.parent !== undefined && byId.get(node.parent)?.initial === node.key

    return {
      id: elkNodeIds.get(node.id)!,
      ...(!isContainer ? { width: size.width, height: size.height } : {}),
      ...(statePorts.length > 0 ? { ports: statePorts } : {}),
      layoutOptions: {
        ...(statePorts.length > 0 ? { [portConstraints]: "FIXED_ORDER" } : {}),
        ...(initial
          ? { "org.eclipse.elk.layered.layering.layerConstraint": "FIRST" }
          : node.type === "final"
            ? { "org.eclipse.elk.layered.layering.layerConstraint": "LAST" }
            : {}),
        ...(isContainer
          ? {
              [padding]: `[top=${header + containerPadding},left=${containerPadding + (node.id === startGutterParent ? startMarkerGutter : 0)},bottom=${containerPadding},right=${containerPadding}]`,
              [algorithm]: "org.eclipse.elk.layered",
              [direction]: "RIGHT",
              [spacingNodeNode]: "32",
              [spacingEdgeNode]: "24",
            }
          : {}),
      },
      ...(isContainer
        ? { children: (children.get(node.id) ?? []).map(buildNode) }
        : {}),
    }
  }

  const elkEdges: ElkEdge[] = routed.map(({ edge, targetIndex }) => {
    const id = routeId(edge, targetIndex)
    const handles = portForRoute.get(id)

    if (!handles)
      throw new Error(`No ELK ports were created for transition ${edge.id}.`)
    const text = transitionText(edge)
    const labelText = [text.event, ...text.detail].join("\n")

    return {
      id: elkEdgeIds.get(id)!,
      sources: [handles.source],
      targets: [handles.target],
      ...(targetIndex === 0 ? { labels: [elkLabel(labelText)] } : {}),
    }
  })

  const engine = await getElk()
  const result = await engine.layout<ElkNode>({
    id: elkGraphId,
    layoutOptions: {
      [algorithm]: "org.eclipse.elk.layered",
      [direction]: "RIGHT",
      [edgeRouting]: "ORTHOGONAL",
      [hierarchyHandling]: "INCLUDE_CHILDREN",
      [spacingNodeNode]: "48",
      [spacingEdgeNode]: "28",
      [spacingEdgeEdge]: "18",
      [edgeCoords]: "ROOT",
      [randomSeed]: "1",
      "org.eclipse.elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "org.eclipse.elk.layered.crossingMinimization.forceNodeModelOrder":
        "true",
    },
    children: [buildNode(root)],
    edges: elkEdges,
  })

  const rootElkId = elkNodeIds.get(root.id)

  if (!rootElkId) throw new Error("ELK root node ID is missing.")
  const rootResult = result.children?.find((child) => child.id === rootElkId)

  if (!rootResult) throw new Error("ELK omitted the compiled graph root state.")
  const offset = {
    x: finite(rootResult.x, `x coordinate for ${root.id}`),
    y: finite(rootResult.y, `y coordinate for ${root.id}`),
  }
  const elkStates = new Map<string, ElkNode>()
  const collectStates = (node: ElkNode) => {
    elkStates.set(node.id, node)

    for (const child of node.children ?? []) collectStates(child)
  }

  collectStates(rootResult)

  const states: LayoutState[] = []
  const visit = (node: GraphNode, parentAbsolute?: Point) => {
    const elkId = elkNodeIds.get(node.id)

    if (!elkId) throw new Error(`ELK ID is missing for state ${node.id}.`)
    const elkNode = elkStates.get(elkId)

    if (!elkNode) throw new Error(`ELK omitted state ${node.id}.`)
    const position =
      node.id === root.id
        ? { x: 0, y: 0 }
        : {
            x: finite(elkNode.x, `x coordinate for ${node.id}`),
            y: finite(elkNode.y, `y coordinate for ${node.id}`),
          }
    const absolute =
      node.id === root.id
        ? { x: 0, y: 0 }
        : {
            x: (parentAbsolute?.x ?? 0) + position.x,
            y: (parentAbsolute?.y ?? 0) + position.y,
          }

    if (!nodeSizes.has(node.id))
      throw new Error(`No measured size for state ${node.id}.`)
    const outputPorts = (elkNode.ports ?? []).map((port): LayoutPort => {
      const kind = portKinds.get(port.id)

      if (!kind) throw new Error(`ELK returned unknown port ${port.id}.`)

      return {
        id: port.id,
        type: kind.type,
        side: kind.side,
        x:
          finite(port.x, `x coordinate for port ${port.id}`) +
          finite(port.width, `width for port ${port.id}`) / 2,
        y:
          finite(port.y, `y coordinate for port ${port.id}`) +
          finite(port.height, `height for port ${port.id}`) / 2,
      }
    })

    states.push({
      id: node.id,
      node,
      ...(node.parent === undefined ? {} : { parentId: node.parent }),
      position,
      absolute,
      width: finite(elkNode.width, `width for state ${node.id}`),
      height: finite(elkNode.height, `height for state ${node.id}`),
      headerHeight: explorerSizing
        ? explorerHeaderHeight(inlineByState.get(node.id) ?? [])
        : headerHeight(node, inlineByState.get(node.id)?.length ?? 0),
      ports: outputPorts,
      inlineTransitions: inlineByState.get(node.id) ?? [],
    })

    for (const child of children.get(node.id) ?? []) visit(child, absolute)
  }

  visit(root)

  const routesById = new Map(
    (result.edges ?? []).map((edge) => [edge.id, edge]),
  )
  const transitions: LayoutTransition[] = routed.map(
    ({ edge, target, targetIndex }) => {
      const id = routeId(edge, targetIndex)
      const elkEdgeId = elkEdgeIds.get(id)

      if (!elkEdgeId)
        throw new Error(`ELK ID is missing for transition ${edge.id}.`)
      const output = routesById.get(elkEdgeId)

      if (!output)
        throw new Error(`ELK omitted transition ${edge.id} to ${target}.`)
      const points = routePoints(output, id).map((point) => ({
        x: finite(point.x, `route x coordinate for ${id}`) - offset.x,
        y: finite(point.y, `route y coordinate for ${id}`) - offset.y,
      }))
      const label = targetIndex === 0 ? output.labels?.[0] : undefined

      if (targetIndex === 0 && !label)
        throw new Error(`ELK omitted the label for transition ${edge.id}.`)

      return {
        id,
        transition: edge,
        sourceId: edge.source,
        targetId: target,
        targetIndex,
        sourceHandle: portForRoute.get(id)!.source,
        targetHandle: portForRoute.get(id)!.target,
        points,
        ...(label
          ? {
              label: {
                x: finite(label.x, `label x coordinate for ${id}`) - offset.x,
                y: finite(label.y, `label y coordinate for ${id}`) - offset.y,
                width: finite(label.width, `label width for ${id}`),
                height: finite(label.height, `label height for ${id}`),
              },
            }
          : {}),
      }
    },
  )

  const width = finite(result.width, "graph width") - offset.x
  const height = finite(result.height, "graph height") - offset.y

  if (width <= 0 || height <= 0)
    throw new Error("ELK returned invalid graph dimensions.")

  return { nodes: states, edges: transitions, width, height }
}
