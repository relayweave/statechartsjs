import type { GraphEdge, GraphModel, GraphNode } from "@relayweave/statecharts"
import {
  defaultExplorerConfig,
  type Disruption,
  type Detour,
  type EdgeKind,
  type EndingTone,
  type ExplorerConfig,
  type MachineAnalysis,
  type PathCondition,
  type PathFlow,
  type PathTransition,
  type RouteChip,
} from "./types.js"
import { isInlineGuard } from "./guards.js"

const SEARCH_BUDGET = 20_000

type Config = ReadonlySet<string>
interface RoutePreference {
  readonly length: number
  readonly ancestorTransitions: number
  readonly historyEntries: number
  readonly documentOrderSum: number
  readonly edgeOrders: readonly number[]
  readonly documentOrders: readonly number[]
}
interface FoundRoute {
  readonly ending: GraphNode
  readonly edgeIds: readonly string[]
  readonly nodes: readonly string[]
  /** Leaves in entry order, repeating re-entered states, with the entering edge. */
  readonly entered: readonly {
    readonly stateId: string
    readonly edgeId?: string
  }[]
  readonly transitions: readonly PathTransition[]
  readonly disrupted: ReadonlySet<string>
  readonly repeated: boolean
  readonly preference: RoutePreference
  readonly firingLeaves: ReadonlyMap<string, string>
  readonly distinguishingEdgeId?: string
}
interface SearchCost {
  readonly length: number
  readonly ancestorTransitions: number
  readonly historyEntries: number
  readonly documentOrderSum: number
}

function compareSearchCost(left: SearchCost, right: SearchCost): number {
  return (
    left.length - right.length ||
    left.ancestorTransitions - right.ancestorTransitions ||
    left.historyEntries - right.historyEntries ||
    left.documentOrderSum - right.documentOrderSum
  )
}

interface SearchState {
  readonly key: string
  readonly configKey: string
  readonly leaves: ReadonlySet<string>
  readonly disruptionClass: string | null
  readonly cost: SearchCost
  readonly sequence: number
  readonly parent?: SearchState
  readonly edge?: GraphEdge
  readonly firingLeaf?: string
}
function compareRoutes(left: FoundRoute, right: FoundRoute): number {
  const primary = left.preference.length - right.preference.length

  if (primary) return primary
  const ancestorDifference =
    left.preference.ancestorTransitions - right.preference.ancestorTransitions

  if (ancestorDifference) return ancestorDifference
  const historyDifference =
    left.preference.historyEntries - right.preference.historyEntries

  if (historyDifference) return historyDifference
  const documentOrderDifference =
    left.preference.documentOrderSum - right.preference.documentOrderSum

  if (documentOrderDifference) return documentOrderDifference

  for (let index = 0; index < left.preference.edgeOrders.length; index++) {
    const difference =
      left.preference.edgeOrders[index]! - right.preference.edgeOrders[index]!

    if (difference) return difference
  }

  for (let index = 0; index < left.preference.documentOrders.length; index++) {
    const difference =
      left.preference.documentOrders[index]! -
      right.preference.documentOrders[index]!

    if (difference) return difference
  }

  return 0
}

function ancestors(id: string, byId: ReadonlyMap<string, GraphNode>): string[] {
  const result: string[] = []
  let node = byId.get(id)

  while (node) {
    result.push(node.id)
    node = node.parent ? byId.get(node.parent) : undefined
  }

  return result
}

function hasDescendantLeaf(
  id: string,
  leaves: Config,
  byId: ReadonlyMap<string, GraphNode>,
): boolean {
  for (const leaf of leaves) if (ancestors(leaf, byId).includes(id)) return true

  return false
}

function initialLeaves(
  node: GraphNode,
  children: ReadonlyMap<string, readonly GraphNode[]>,
  byId: ReadonlyMap<string, GraphNode>,
): string[] {
  if (node.type === "history") {
    const parent = node.parent ? byId.get(node.parent) : undefined
    const fallback =
      node.historyTarget ??
      children
        .get(parent?.id ?? "")
        ?.find((child) => child.key === parent?.initial)?.id

    return fallback ? initialLeaves(byId.get(fallback)!, children, byId) : []
  }

  const states = (children.get(node.id) ?? []).filter(
    (child) => child.type !== "history",
  )

  if (node.type === "parallel")
    return states.flatMap((child) => initialLeaves(child, children, byId))

  if (node.type === "compound") {
    const first = states.find((child) => child.key === node.initial)

    return first ? initialLeaves(first, children, byId) : []
  }

  return [node.id]
}

function entered(
  targetId: string,
  children: ReadonlyMap<string, readonly GraphNode[]>,
  byId: ReadonlyMap<string, GraphNode>,
): string[] {
  const target = byId.get(targetId)!

  if (target.type === "history") return initialLeaves(target, children, byId)

  return initialLeaves(target, children, byId)
}

function activeAncestors(
  leaves: Config,
  byId: ReadonlyMap<string, GraphNode>,
): Set<string> {
  const active = new Set<string>()

  for (const leaf of leaves)
    for (const id of ancestors(leaf, byId)) active.add(id)

  return active
}

function complete(
  id: string,
  leaves: Config,
  byId: ReadonlyMap<string, GraphNode>,
  children: ReadonlyMap<string, readonly GraphNode[]>,
): boolean {
  const node = byId.get(id)

  if (!node) return false
  const regions = (children.get(id) ?? []).filter(
    (child) => child.type !== "history",
  )

  if (!regions.length) return false

  if (node.type === "parallel")
    return regions.every((region) =>
      completeRegion(region, leaves, byId, children),
    )

  return regions.some(
    (region) =>
      hasDescendantLeaf(region.id, leaves, byId) &&
      completeRegion(region, leaves, byId, children),
  )
}

function completeRegion(
  node: GraphNode,
  leaves: Config,
  byId: ReadonlyMap<string, GraphNode>,
  children: ReadonlyMap<string, readonly GraphNode[]>,
): boolean {
  if (node.type === "final") return true

  if (node.type === "parallel") return complete(node.id, leaves, byId, children)

  if (node.type !== "compound") return false
  const child = (children.get(node.id) ?? []).find((item) =>
    hasDescendantLeaf(item.id, leaves, byId),
  )

  return child ? completeRegion(child, leaves, byId, children) : false
}

/** A root or region can end only when every parallel region can reach a final state. */
function canComplete(
  node: GraphNode,
  children: ReadonlyMap<string, readonly GraphNode[]>,
): boolean {
  if (node.type === "final") return true
  const regions = (children.get(node.id) ?? []).filter(
    (child) => child.type !== "history",
  )

  if (node.type === "parallel")
    return (
      regions.length > 0 &&
      regions.every((region) => canComplete(region, children))
    )

  return node.type === "compound"
    ? regions.some((region) => canComplete(region, children))
    : false
}

function isEnding(
  root: GraphNode,
  leaves: Config,
  byId: ReadonlyMap<string, GraphNode>,
  children: ReadonlyMap<string, readonly GraphNode[]>,
): boolean {
  const direct = children.get(root.id) ?? []

  if (root.type === "parallel") return complete(root.id, leaves, byId, children)

  return direct.some((node) => node.type === "final" && leaves.has(node.id))
}

function lca(
  ids: readonly string[],
  byId: ReadonlyMap<string, GraphNode>,
): string | undefined {
  const chains = ids.map((id) => ancestors(id, byId).toReversed())
  let common: string | undefined

  for (let i = 0; i < (chains[0]?.length ?? 0); i++) {
    const candidate = chains[0]![i]!

    if (chains.every((chain) => chain[i] === candidate)) common = candidate
    else break
  }

  return common
}

function transition(
  leaves: Config,
  edge: GraphEdge,
  children: ReadonlyMap<string, readonly GraphNode[]>,
  byId: ReadonlyMap<string, GraphNode>,
): Config {
  const targets = edge.targets.flatMap((target) =>
    entered(target, children, byId),
  )
  const domain = lca([edge.source, ...edge.targets], byId) ?? edge.source
  const next = new Set(
    [...leaves].filter((leaf) => !ancestors(leaf, byId).includes(domain)),
  )

  if (!edge.targets.length) return new Set(leaves)

  for (const leaf of targets) next.add(leaf)

  return next
}

function configKey(leaves: Config): string {
  return [...leaves].toSorted().join("\u0000")
}

function eventName(edge: GraphEdge): string {
  return edge.kind === "after"
    ? `after ${typeof edge.delay === "number" ? `${edge.delay}ms` : edge.delay}`
    : edge.event
}

/** Generated invocation IDs (`<state>:invoke:<n>`) read better as their source name. */
function serviceLabels(graph: GraphModel): ReadonlyMap<string, string> {
  const labels = new Map<string, string>()

  for (const node of graph.nodes)
    for (const [index, invocation] of node.invokes.entries())
      labels.set(
        invocation.id,
        invocation.id === `${node.id}:invoke:${index}`
          ? invocation.src
          : invocation.id,
      )

  return labels
}

function conditions(
  edge: GraphEdge,
  services: ReadonlyMap<string, string>,
): PathCondition[] {
  const result: PathCondition[] = []

  if (edge.guard)
    result.push({
      kind: "guard",
      text: isInlineGuard(edge.guard)
        ? `inline on ${eventName(edge)}`
        : edge.guard,
      edgeId: edge.id,
    })

  if (edge.kind === "after")
    result.push({
      kind: "timer",
      text:
        typeof edge.delay === "number" ? `${edge.delay}ms` : `${edge.delay}`,
      edgeId: edge.id,
    })
  else if (edge.invocationId)
    result.push({
      kind: "service",
      text: `${services.get(edge.invocationId) ?? edge.invocationId} ${edge.kind === "error" ? "rejects" : "resolves"}`,
      edgeId: edge.id,
    })
  else if (edge.kind === "event")
    result.push({ kind: "event", text: eventName(edge), edgeId: edge.id })
  else if (edge.kind === "done")
    result.push({ kind: "event", text: "done", edgeId: edge.id })

  return result
}

function slug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "path"
  )
}

function searchRoutes(
  initial: readonly string[],
  root: GraphNode,
  allFinals: readonly GraphNode[],
  parallelRoot: boolean,
  graph: GraphModel,
  children: ReadonlyMap<string, readonly GraphNode[]>,
  byId: ReadonlyMap<string, GraphNode>,
  disruptionEdges: ReadonlySet<string>,
  terminalFailureEdges: ReadonlySet<string> = new Set(),
): { readonly routes: readonly FoundRoute[]; readonly truncated: boolean } {
  const viable = graph.edges.filter(
    (edge) => !edge.forbidden && edge.targets.length,
  )
  const documentOrder = new Map(
    graph.edges.map((edge, index) => [edge.id, index]),
  )
  const seedLeaves = new Set(initial)
  const initialKey = configKey(seedLeaves)
  const initialState: SearchState = {
    key: JSON.stringify([initialKey, null]),
    configKey: initialKey,
    leaves: seedLeaves,
    disruptionClass: null,
    cost: {
      length: 0,
      ancestorTransitions: 0,
      historyEntries: 0,
      documentOrderSum: 0,
    },
    sequence: 0,
  }
  const best = new Map([[initialState.key, initialState]])
  const queue: SearchState[] = []
  let sequence = 1
  let truncated = false
  const compareState = (left: SearchState, right: SearchState): number =>
    compareSearchCost(left.cost, right.cost) || left.sequence - right.sequence
  const push = (state: SearchState): void => {
    queue.push(state)
    let index = queue.length - 1

    while (index > 0) {
      const parent = Math.floor((index - 1) / 2)

      if (compareState(queue[parent]!, state) <= 0) break
      queue[index] = queue[parent]!
      index = parent
    }

    queue[index] = state
  }

  const pop = (): SearchState | undefined => {
    const first = queue[0]
    const last = queue.pop()

    if (queue.length && last) {
      let index = 0

      while (true) {
        const left = index * 2 + 1
        const right = left + 1
        let child = left

        if (
          right < queue.length &&
          compareState(queue[right]!, queue[left]!) < 0
        )
          child = right

        if (child >= queue.length || compareState(last, queue[child]!) <= 0)
          break

        queue[index] = queue[child]!
        index = child
      }

      queue[index] = last
    }

    return first
  }

  const routes = new Map<string, FoundRoute>()
  const makeRoute = (terminal: SearchState): FoundRoute => {
    const chain: SearchState[] = []
    let current: SearchState | undefined = terminal

    while (current) {
      chain.push(current)
      current = current.parent
    }

    chain.reverse()
    const nodes = new Set<string>()
    const edgeIds = new Set<string>()
    const firingLeaves = new Map<string, string>()
    const edgeOrders: number[] = []
    const documentOrders: number[] = []
    const seenConfigs = new Set<string>()
    let repeated = false
    const enteredLeaves: { stateId: string; edgeId?: string }[] = []
    const transitions: PathTransition[] = []
    let previousLeaves: ReadonlySet<string> = new Set()

    for (const state of chain) {
      if (seenConfigs.has(state.configKey)) repeated = true
      seenConfigs.add(state.configKey)

      for (const id of activeAncestors(state.leaves, byId))
        if (id !== root.id && byId.get(id)?.type !== "history") nodes.add(id)

      for (const leaf of state.leaves)
        if (!previousLeaves.has(leaf))
          enteredLeaves.push({
            stateId: leaf,
            ...(state.edge ? { edgeId: state.edge.id } : {}),
          })

      if (state.edge)
        transitions.push({
          edgeId: state.edge.id,
          exits: [...previousLeaves].filter((leaf) => !state.leaves.has(leaf)),
          enters: [...state.leaves].filter((leaf) => !previousLeaves.has(leaf)),
        })
      previousLeaves = state.leaves

      if (!state.edge) continue
      edgeIds.add(state.edge.id)
      edgeOrders.push(state.edge.order)
      documentOrders.push(documentOrder.get(state.edge.id)!)

      if (state.firingLeaf && !firingLeaves.has(state.edge.id))
        firingLeaves.set(state.edge.id, state.firingLeaf)
    }

    const ending = parallelRoot
      ? root
      : allFinals.find((node) => terminal.leaves.has(node.id))!
    const route: FoundRoute = {
      ending,
      edgeIds: [...edgeIds],
      nodes: [...nodes],
      entered: enteredLeaves,
      transitions,
      disrupted: terminal.disruptionClass
        ? new Set([terminal.disruptionClass])
        : new Set(),
      repeated,
      preference: {
        length: terminal.cost.length,
        ancestorTransitions: terminal.cost.ancestorTransitions,
        historyEntries: terminal.cost.historyEntries,
        documentOrderSum: terminal.cost.documentOrderSum,
        edgeOrders,
        documentOrders,
      },
      firingLeaves,
      ...(terminal.disruptionClass
        ? { distinguishingEdgeId: terminal.disruptionClass }
        : {}),
    }
    const routeKey = `${ending.id}|${terminal.disruptionClass ?? ""}`
    const previous = routes.get(routeKey)

    if (!previous || compareRoutes(route, previous) < 0)
      routes.set(routeKey, route)

    return route
  }

  push(initialState)

  while (queue.length) {
    const state = pop()!

    if (best.get(state.key) !== state) continue

    if (isEnding(root, state.leaves, byId, children)) {
      makeRoute(state)
      continue
    }

    const active = activeAncestors(state.leaves, byId)

    for (const edge of viable) {
      if (
        !active.has(edge.source) ||
        (edge.kind === "done" &&
          edge.invocationId === undefined &&
          !complete(edge.source, state.leaves, byId, children))
      )
        continue

      const leaves = transition(state.leaves, edge, children, byId)
      const key = configKey(leaves)

      if (key === state.configKey) continue
      let disruptionClass = state.disruptionClass

      if (disruptionEdges.has(edge.id)) {
        if (
          disruptionClass &&
          disruptionClass !== edge.id &&
          !terminalFailureEdges.has(edge.id)
        )
          continue
        disruptionClass ??= edge.id
      }

      const stateKey = JSON.stringify([key, disruptionClass])
      const cost: SearchCost = {
        length: state.cost.length + 1,
        ancestorTransitions:
          state.cost.ancestorTransitions +
          Number(!state.leaves.has(edge.source)),
        historyEntries:
          state.cost.historyEntries +
          edge.targets.filter((id) => byId.get(id)?.type === "history").length,
        documentOrderSum:
          state.cost.documentOrderSum + documentOrder.get(edge.id)!,
      }
      const previous = best.get(stateKey)

      if (previous && compareSearchCost(cost, previous.cost) >= 0) continue

      if (!previous && best.size >= SEARCH_BUDGET) {
        truncated = true
        break
      }

      const firingLeaf =
        [...state.leaves].find((leaf) =>
          ancestors(leaf, byId).includes(edge.source),
        ) ?? edge.source
      const next: SearchState = {
        key: stateKey,
        configKey: key,
        leaves,
        disruptionClass,
        cost,
        sequence: sequence++,
        parent: state,
        edge,
        firingLeaf,
      }

      best.set(stateKey, next)
      push(next)
    }

    if (truncated) break
  }

  return { routes: [...routes.values()], truncated }
}

export function analyzeMachine(
  graph: GraphModel,
  config: ExplorerConfig = defaultExplorerConfig,
): MachineAnalysis {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const children = new Map<string, GraphNode[]>()

  for (const node of graph.nodes)
    if (node.parent) {
      const list = children.get(node.parent) ?? []

      list.push(node)
      children.set(node.parent, list)
    }

  const root = byId.get(graph.id)!
  const initial = initialLeaves(root, children, byId)
  const initialStateIds = initial.length
    ? ancestors(initial[0]!, byId)
        .toReversed()
        .filter((id) => id !== root.id)
    : []
  const allFinals = graph.nodes.filter(
    (node) => node.type === "final" && node.parent === root.id,
  )
  const parallelRoot = root.type === "parallel"
  // A parallel root ends only when every region can reach a final state.
  const endingsNodes = parallelRoot
    ? canComplete(root, children)
      ? [root]
      : []
    : allFinals
  const edgeById = new Map(graph.edges.map((edge) => [edge.id, edge]))
  const initialActive = activeAncestors(new Set(initial), byId)
  const depth = new Map<string, number>([...initialActive].map((id) => [id, 0]))
  const transitionsBySource = new Map<string, GraphEdge[]>()

  for (const edge of graph.edges)
    if (!edge.forbidden && edge.targets.length) {
      const list = transitionsBySource.get(edge.source) ?? []

      list.push(edge)
      transitionsBySource.set(edge.source, list)
    }

  const queue = [...initialActive]

  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor]!

    for (const edge of transitionsBySource.get(id) ?? [])
      for (const target of edge.targets)
        if (!depth.has(target)) {
          depth.set(target, (depth.get(id) ?? 0) + 1)
          queue.push(target)
        }
  }

  const disruptions: Disruption[] = []
  const disruptionEdges = new Set<string>()
  const detours: Detour[] = []

  for (const edge of graph.edges) {
    if (edge.forbidden) continue
    const target = edge.targets[0] ?? edge.source
    const toConfiguredFailure = edge.targets.some((id) => {
      const node = byId.get(id)!

      return (
        node.type === "final" &&
        (config.endings[id] === "failure" ||
          config.endings[node.key] === "failure")
      )
    })
    const why =
      edge.kind === "error"
        ? "service error"
        : config.disruptionEvents.includes(edge.event)
          ? "configured disruption event"
          : toConfiguredFailure
            ? "failure ending"
            : undefined

    if (why) {
      disruptionEdges.add(edge.id)
      disruptions.push({
        edgeId: edge.id,
        event: eventName(edge),
        from: edge.source,
        to: target,
        why,
      })
    }

    if (!edge.targets.length) continue
    const loop = edge.targets.includes(edge.source)
    const sourceDepth = depth.get(edge.source)
    const back =
      sourceDepth !== undefined &&
      edge.targets.some((id) => {
        const targetDepth = depth.get(id)

        return targetDepth !== undefined && targetDepth < sourceDepth
      })

    if (loop || back)
      detours.push({
        edgeId: edge.id,
        event: eventName(edge),
        from: edge.source,
        to: target,
        loops: loop || back,
      })
  }

  const initialSearch = searchRoutes(
    initial,
    root,
    allFinals,
    parallelRoot,
    graph,
    children,
    byId,
    disruptionEdges,
  )
  let found = initialSearch.routes
  let truncated = initialSearch.truncated
  const tones = new Map<string, EndingTone>()

  for (const ending of endingsNodes) {
    const override = config.endings[ending.id] ?? config.endings[ending.key]

    tones.set(
      ending.id,
      override ??
        (found.some(
          (route) => route.ending.id === ending.id && !route.disrupted.size,
        )
          ? "success"
          : "failure"),
    )
  }

  let addedFailureDisruptions = false
  const terminalFailureEdges = new Set<string>()

  for (const edge of graph.edges) {
    if (edge.forbidden) continue

    for (const targetId of edge.targets) {
      const target = byId.get(targetId)!
      const failureEnding =
        tones.get(targetId) === "failure" ||
        (parallelRoot && tones.get(root.id) === "failure")

      if (target.type !== "final" || !failureEnding) continue
      terminalFailureEdges.add(edge.id)

      if (disruptionEdges.has(edge.id)) continue
      disruptionEdges.add(edge.id)
      addedFailureDisruptions = true
      disruptions.push({
        edgeId: edge.id,
        event: eventName(edge),
        from: edge.source,
        to: targetId,
        why: "failure ending",
      })
    }
  }

  if (addedFailureDisruptions) {
    const finalSearch = searchRoutes(
      initial,
      root,
      allFinals,
      parallelRoot,
      graph,
      children,
      byId,
      disruptionEdges,
      terminalFailureEdges,
    )

    found = finalSearch.routes
    truncated ||= finalSearch.truncated
  }

  const routes = found
  const endings = endingsNodes.map((node) => ({
    id: node.id,
    label: parallelRoot
      ? (children.get(node.id) ?? [])
          .filter((child) => child.type !== "history")
          .map((region) => findFinalLabel(region, children))
          .filter(Boolean)
          .join(" + ")
      : node.key,
    tone: tones.get(node.id)!,
  }))
  const pathFlows: PathFlow[] = []
  const nameClaims = new Set<string>()
  const orderedRoutes = routes.toSorted(
    (left, right) =>
      Number(left.disrupted.size > 0) - Number(right.disrupted.size > 0) ||
      compareRoutes(left, right),
  )
  const pathFiringLeaves = new Map<string, ReadonlyMap<string, string>>()

  const services = serviceLabels(graph)

  const distinguishingDisruption = (route: FoundRoute) =>
    route.distinguishingEdgeId
      ? edgeById.get(route.distinguishingEdgeId)
      : [...route.edgeIds]
          .map((id) => edgeById.get(id)!)
          .find((edge) => disruptionEdges.has(edge.id))
  // "Happy path" names the way a machine succeeds; with several success endings
  // (a checkout that can be paid or cancelled) no single route is "the" happy one.
  const cleanSuccessEndings = new Set(
    orderedRoutes
      .filter(
        (route) =>
          !distinguishingDisruption(route) &&
          tones.get(route.ending.id) === "success",
      )
      .map((route) => route.ending.id),
  )

  for (const route of orderedRoutes) {
    const edgeIds = [...route.edgeIds]
    const relevant = edgeIds.map((id) => edgeById.get(id)!)
    const routeDisruption = distinguishingDisruption(route)
    const firstHappy =
      !routeDisruption &&
      tones.get(route.ending.id) === "success" &&
      cleanSuccessEndings.size === 1 &&
      !nameClaims.has("Happy path")
    const firingLeaf = routeDisruption
      ? route.firingLeaves.get(routeDisruption.id)
      : undefined
    const sourceLabel = firingLeaf ? byId.get(firingLeaf)?.key : undefined
    const eventLabel = routeDisruption?.invocationId
      ? `${services.get(routeDisruption.invocationId) ?? routeDisruption.invocationId} error`
      : routeDisruption
        ? `${eventName(routeDisruption)}${sourceLabel ? ` in ${sourceLabel}` : ""}`
        : ""
    const tone = tones.get(route.ending.id)
    let name = firstHappy
      ? "Happy path"
      : routeDisruption
        ? `${tone === "success" ? "Recover" : tone === "failure" ? "Failed" : `Reach ${route.ending.key}`} after ${eventLabel}`
        : `Reach ${route.ending.key}`

    if (nameClaims.has(name)) name = `${name} (${route.ending.key})`
    nameClaims.add(name)
    let id = slug(name)
    const base = id
    let suffix = 2

    while (pathFlows.some((path) => path.id === id)) id = `${base}-${suffix++}`
    const states = route.nodes.filter(
      (nodeId) => nodeId !== root.id && byId.get(nodeId)?.type !== "history",
    )
    const finalIds = new Set(
      route.ending.type === "parallel"
        ? (children.get(route.ending.id) ?? []).flatMap((region) => {
            const findFinals = (node: GraphNode): string[] =>
              node.type === "final"
                ? [node.id]
                : (children.get(node.id) ?? []).flatMap(findFinals)

            return findFinals(region).filter((finalId) =>
              route.nodes.includes(finalId),
            )
          })
        : [route.ending.id],
    )
    const chips: RouteChip[] = route.entered.map(({ stateId, edgeId }) => ({
      label: byId.get(stateId)!.key,
      stateId,
      tone: finalIds.has(stateId)
        ? "final"
        : edgeId !== undefined && disruptionEdges.has(edgeId)
          ? "disruption"
          : "default",
    }))
    const seenConditionTexts = new Set<string>()
    const pathConditions = relevant
      .flatMap((edge) => conditions(edge, services))
      .filter((condition) => {
        if (seenConditionTexts.has(condition.text)) return false
        seenConditionTexts.add(condition.text)

        return true
      })

    pathFiringLeaves.set(id, route.firingLeaves)

    pathFlows.push({
      id,
      name,
      ending: route.ending.id,
      endingLabel: endings.find((item) => item.id === route.ending.id)!.label,
      endingTone: tones.get(route.ending.id)!,
      nodeIds: states,
      edgeIds,
      transitions: route.transitions,
      route: chips,
      conditions: pathConditions,
      scenarios: [],
      mayRepeat: route.repeated,
    })
  }

  // Never collapse a route's final step; the last shared step stays as context.
  const shared =
    pathFlows.length > 1
      ? Math.min(...pathFlows.map((path) => path.route.length)) - 1
      : 0
  let sharedPrefix = 0

  while (
    sharedPrefix < shared &&
    pathFlows.every(
      (path) =>
        path.route[sharedPrefix]?.stateId ===
        pathFlows[0]?.route[sharedPrefix]?.stateId,
    )
  )
    sharedPrefix++
  // Collapse only a meaningful shared prefix, keeping its last state as context.
  const compressedPaths =
    sharedPrefix >= 3
      ? pathFlows.map((path) => ({
          ...path,
          route: [
            { label: "…", tone: "elided" as const },
            ...path.route.slice(sharedPrefix - 1),
          ],
        }))
      : pathFlows
  const edgeKinds: Record<string, EdgeKind> = {}

  for (const edge of graph.edges)
    edgeKinds[edge.id] = disruptionEdges.has(edge.id)
      ? "disruption"
      : detours.some((item) => item.edgeId === edge.id)
        ? "detour"
        : "normal"
  const enrichedDisruptions = disruptions.map((item) => {
    const path = compressedPaths.find((flow) =>
      flow.edgeIds.includes(item.edgeId),
    )
    const firingLeaf = path
      ? pathFiringLeaves.get(path.id)?.get(item.edgeId)
      : undefined

    return {
      ...item,
      from: firingLeaf ?? item.from,
      ...(path ? { pathId: path.id } : {}),
    }
  })

  return {
    version: 1,
    initialStateIds,
    endings,
    paths: compressedPaths,
    disruptions: enrichedDisruptions,
    detours,
    edgeKinds,
    counts: {
      states: graph.nodes.filter(
        (node) => node.id !== root.id && node.type !== "history",
      ).length,
      endings: endings.length,
      guards: new Set(
        graph.edges.flatMap((edge) => (edge.guard ? [edge.guard] : [])),
      ).size,
      disruptions: enrichedDisruptions.length,
    },
    truncated,
  }
}

function findFinalLabel(
  node: GraphNode,
  children: ReadonlyMap<string, readonly GraphNode[]>,
): string {
  if (node.type === "final") return node.key
  const final = (children.get(node.id) ?? [])
    .filter((child) => child.type !== "history")
    .map((child) => findFinalLabel(child, children))
    .find(Boolean)

  if (final) return final
  const initial =
    node.type === "compound"
      ? children.get(node.id)?.find((child) => child.key === node.initial)
      : undefined

  return initial ? findFinalLabel(initial, children) : ""
}
