import type { GraphEdge, GraphModel, GraphNode } from "./types.js"
import { jsonValue } from "./json.js"
import { isRecord } from "./validation.js"

const nodeKinds = new Set([
  "atomic",
  "compound",
  "parallel",
  "final",
  "history",
])
const edgeKinds: readonly GraphEdge["kind"][] = [
  "event",
  "always",
  "after",
  "done",
  "error",
]

function invalid(path: string, message: string): never {
  throw new TypeError(`${path}: ${message}`)
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) invalid(path, "expected object")

  return value
}

function keys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
): void {
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) invalid(`${path}.${key}`, "unsupported field")
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || !value)
    invalid(path, "expected nonempty string")

  return value
}

function strings(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) invalid(path, "expected string array")

  return value.map((item: unknown, index: number) => {
    if (typeof item !== "string")
      invalid(`${path}[${index}]`, "expected string")

    return item
  })
}

function beneath(
  id: string,
  ancestor: string,
  nodes: ReadonlyMap<string, GraphNode>,
): boolean {
  let node = nodes.get(id)

  while (node) {
    if (node.id === ancestor) return true
    node = node.parent === undefined ? undefined : nodes.get(node.parent)
  }

  return false
}

/** Structural metadata only: names never become executable guard/action/service closures. */
export function parseGraph(input: unknown): GraphModel {
  const value = record(jsonValue(input, "graph"), "graph")

  keys(value, ["version", "id", "nodes", "edges"], "graph")

  if (value.version !== 2)
    invalid("graph.version", "expected protocol version 2")
  const id = text(value.id, "graph.id")

  if (!Array.isArray(value.nodes) || !value.nodes.length)
    invalid("graph.nodes", "expected nonempty node array")

  if (!Array.isArray(value.edges)) invalid("graph.edges", "expected edge array")
  const byId = new Map<string, GraphNode>()
  const nodes: GraphNode[] = value.nodes.map((raw: unknown, index: number) => {
    const path = `graph.nodes[${index}]`
    const node = record(raw, path)

    keys(
      node,
      [
        "id",
        "key",
        "parent",
        "type",
        "initial",
        "history",
        "historyTarget",
        "tags",
        "meta",
        "entry",
        "exit",
        "invokes",
      ],
      path,
    )
    const nodeId = text(node.id, `${path}.id`)

    if (byId.has(nodeId)) invalid(`${path}.id`, "duplicate node id")
    const key = text(node.key, `${path}.key`)

    if (node.parent !== undefined && key.includes("."))
      invalid(`${path}.key`, "state keys cannot contain dots")
    const type = text(node.type, `${path}.type`)

    if (!nodeKinds.has(type)) invalid(`${path}.type`, "unknown state kind")

    if (node.meta !== undefined) record(node.meta, `${path}.meta`)

    if (!Array.isArray(node.invokes))
      invalid(`${path}.invokes`, "expected invocation array")
    const parsed: GraphNode = {
      id: nodeId,
      key,
      type,
      ...(node.parent === undefined
        ? {}
        : { parent: text(node.parent, `${path}.parent`) }),
      ...(node.initial === undefined
        ? {}
        : { initial: text(node.initial, `${path}.initial`) }),
      ...(node.history === undefined
        ? {}
        : { history: text(node.history, `${path}.history`) }),
      ...(node.historyTarget === undefined
        ? {}
        : { historyTarget: text(node.historyTarget, `${path}.historyTarget`) }),
      tags: strings(node.tags, `${path}.tags`),
      entry: strings(node.entry, `${path}.entry`),
      exit: strings(node.exit, `${path}.exit`),
      ...(node.meta === undefined
        ? {}
        : { meta: record(node.meta, `${path}.meta`) }),
      invokes: node.invokes.map((rawInvoke: unknown, invokeIndex: number) => {
        const invokePath = `${path}.invokes[${invokeIndex}]`
        const invoke = record(rawInvoke, invokePath)

        keys(invoke, ["id", "src"], invokePath)

        return {
          id: text(invoke.id, `${invokePath}.id`),
          src: text(invoke.src, `${invokePath}.src`),
        }
      }),
    }

    byId.set(nodeId, parsed)

    return parsed
  })
  const roots = nodes.filter((node) => node.parent === undefined)

  if (roots.length !== 1 || roots[0]!.id !== id)
    invalid("graph.nodes", "expected exactly one root matching graph.id")
  const childKeys = new Map<string, Set<string>>()
  const invokeOwners = new Map<string, string>()

  for (const node of nodes) {
    const path = `graph.nodes.${node.id}`

    if (node.parent !== undefined) {
      const parent = byId.get(node.parent)

      if (!parent) invalid(`${path}.parent`, "unknown parent")

      if (parent.type !== "compound" && parent.type !== "parallel")
        invalid(`${path}.parent`, "parent cannot contain states")
      const siblings = childKeys.get(node.parent) ?? new Set<string>()

      if (siblings.has(node.key))
        invalid(`${path}.key`, "duplicate sibling key")
      siblings.add(node.key)
      childKeys.set(node.parent, siblings)
      const visited = new Set([node.id])
      let ancestor: string | undefined = node.parent

      while (ancestor !== undefined) {
        if (visited.has(ancestor)) invalid(`${path}.parent`, "hierarchy cycle")
        visited.add(ancestor)
        ancestor = byId.get(ancestor)?.parent
      }
    }

    for (const invocation of node.invokes) {
      if (invokeOwners.has(invocation.id))
        invalid(`${path}.invokes`, "duplicate invocation id")

      if (node.type === "final" || node.type === "history")
        invalid(`${path}.invokes`, "state kind cannot own invocations")
      invokeOwners.set(invocation.id, node.id)
    }
  }

  for (const node of nodes) {
    const path = `graph.nodes.${node.id}`
    const children = nodes.filter((child) => child.parent === node.id)

    if (node.type === "compound") {
      if (
        node.initial === undefined ||
        !children.some((child) => child.key === node.initial)
      )
        invalid(`${path}.initial`, "unknown initial child")
    } else if (node.initial !== undefined)
      invalid(`${path}.initial`, "initial requires a compound state")

    if (
      node.type === "parallel" &&
      !children.some((child) => child.type !== "history")
    )
      invalid(path, "parallel state needs regions")

    if (node.type === "history") {
      if (
        node.parent === undefined ||
        !["shallow", "deep"].includes(node.history ?? "")
      )
        invalid(
          `${path}.history`,
          "history requires parent and shallow/deep mode",
        )

      if (
        node.historyTarget !== undefined &&
        (node.historyTarget === node.id ||
          !beneath(node.historyTarget, node.parent, byId))
      )
        invalid(
          `${path}.historyTarget`,
          "default must resolve within the history parent",
        )

      if (
        node.historyTarget === undefined &&
        byId.get(node.parent)?.initial === undefined
      )
        invalid(
          `${path}.historyTarget`,
          "history requires default or parent initial",
        )
    } else if (node.history !== undefined || node.historyTarget !== undefined)
      invalid(`${path}.history`, "history fields require a history pseudostate")
  }

  for (const node of nodes) {
    if (node.type !== "history") continue

    const path = `graph.nodes.${node.id}.historyTarget`
    const visited = new Map<string, number>()
    const chain: string[] = []
    let current: GraphNode | undefined = node

    while (current?.type === "history") {
      const cycleStart = visited.get(current.id)

      if (cycleStart !== undefined)
        invalid(
          path,
          `history default cycle: ${[...chain.slice(cycleStart), current.id].join(" -> ")}`,
        )

      visited.set(current.id, chain.length)
      chain.push(current.id)
      const parent = byId.get(current.parent!)
      const fallback: string | undefined =
        current.historyTarget ??
        nodes.find(
          (child) =>
            child.parent === parent!.id && child.key === parent!.initial,
        )?.id

      current = fallback === undefined ? undefined : byId.get(fallback)
    }
  }

  const ids = new Set<string>()
  const orders = new Map<string, number>()
  const edges: GraphEdge[] = value.edges.map((raw: unknown, index: number) => {
    const path = `graph.edges[${index}]`
    const edge = record(raw, path)

    keys(
      edge,
      [
        "id",
        "source",
        "targets",
        "event",
        "kind",
        "order",
        "forbidden",
        "delay",
        "invocationId",
        "guard",
        "actions",
        "reenter",
      ],
      path,
    )
    const edgeId = text(edge.id, `${path}.id`)

    if (ids.has(edgeId)) invalid(`${path}.id`, "duplicate edge id")
    ids.add(edgeId)
    const source = text(edge.source, `${path}.source`)

    if (!byId.has(source)) invalid(`${path}.source`, "unknown source node")
    const targets = strings(edge.targets, `${path}.targets`)

    if (targets.some((target) => !byId.has(target)))
      invalid(`${path}.targets`, "unknown target node")

    if (new Set(targets).size !== targets.length)
      invalid(`${path}.targets`, "duplicate targets")
    const event = text(edge.event, `${path}.event`)

    if (!edgeKinds.includes(edge.kind as GraphEdge["kind"]))
      invalid(`${path}.kind`, "unknown transition kind")
    const kind = edge.kind as GraphEdge["kind"]

    if (
      typeof edge.order !== "number" ||
      !Number.isSafeInteger(edge.order) ||
      edge.order < 0
    )
      invalid(`${path}.order`, "expected ordered alternative index")
    const group = JSON.stringify([source, kind, event])

    if (edge.order !== (orders.get(group) ?? 0))
      invalid(
        `${path}.order`,
        "alternatives must be contiguous in definition order",
      )
    orders.set(group, edge.order + 1)

    if (
      typeof edge.reenter !== "boolean" ||
      typeof edge.forbidden !== "boolean"
    )
      invalid(path, "expected boolean reenter and forbidden")
    const actions = strings(edge.actions, `${path}.actions`)
    const guard =
      edge.guard === undefined ? undefined : text(edge.guard, `${path}.guard`)

    if (
      edge.forbidden &&
      (targets.length || actions.length || guard !== undefined || edge.reenter)
    )
      invalid(`${path}.forbidden`, "forbidden handler cannot execute behavior")

    if (
      byId.get(source)?.type === "history" ||
      byId.get(source)?.type === "final"
    )
      invalid(`${path}.source`, "pseudostate/final cannot handle transitions")

    if (kind === "always" && event !== "always")
      invalid(`${path}.event`, "eventless descriptor must be always")

    if (kind === "after") {
      if (!event.startsWith("relayweave.after."))
        invalid(`${path}.event`, "expected delayed event descriptor")

      if (!(
        (typeof edge.delay === "number" &&
          Number.isFinite(edge.delay) &&
          edge.delay >= 0) ||
        (typeof edge.delay === "string" && edge.delay.length)
      ))
        invalid(
          `${path}.delay`,
          "expected finite delay or registered delay name",
        )
    } else if (edge.delay !== undefined)
      invalid(`${path}.delay`, "delay belongs to after transitions")
    const invocationId =
      edge.invocationId === undefined
        ? undefined
        : text(edge.invocationId, `${path}.invocationId`)

    if (invocationId !== undefined) {
      if (
        (kind !== "done" && kind !== "error") ||
        invokeOwners.get(invocationId) !== source
      )
        invalid(`${path}.invocationId`, "unknown invocation on source state")

      if (event !== `relayweave.${kind}.actor.${invocationId}`)
        invalid(`${path}.event`, "invocation event descriptor mismatch")
    } else if (
      kind === "error" ||
      (kind === "done" && event !== `relayweave.done.state.${source}`)
    )
      invalid(`${path}.event`, "completion event descriptor mismatch")

    for (let a = 0; a < targets.length; a++)
      for (let b = a + 1; b < targets.length; b++) {
        const left = targets[a]!
        const right = targets[b]!
        let common = byId.get(left)

        while (common && !beneath(right, common.id, byId))
          common =
            common.parent === undefined ? undefined : byId.get(common.parent)

        if (
          common?.type !== "parallel" ||
          common.id === left ||
          common.id === right
        )
          invalid(
            `${path}.targets`,
            "multiple targets require distinct parallel regions",
          )
      }

    return {
      id: edgeId,
      source,
      targets,
      event,
      kind,
      order: edge.order,
      forbidden: edge.forbidden,
      actions,
      reenter: edge.reenter,
      ...(guard === undefined ? {} : { guard }),
      ...(kind !== "after" ? {} : { delay: edge.delay as number | string }),
      ...(invocationId === undefined ? {} : { invocationId }),
    }
  })

  return { version: 2, id, nodes, edges }
}
