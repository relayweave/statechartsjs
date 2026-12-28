import type { GraphModel, InspectionEvent } from "@relayweave/statecharts"

/** JSON text for display; never throws on cycles or BigInt. */
export function formatValue(value: unknown, space?: number): string {
  if (value === undefined) return "—"

  try {
    return JSON.stringify(value, null, space) ?? "null"
  } catch {
    return String(value)
  }
}

/** What the actor actually decided for a transition, from the retained records. */
export function describeDecision(
  transitionId: string,
  records: readonly InspectionEvent[],
): string {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const event = records[index]!

    if (event.transitionId !== transitionId) continue

    if (event.type === "transition") return "SELECTED"

    if (event.type === "transition-conflict")
      return `CONFLICTED · ${formatValue(event.detail)}`

    if (event.type === "forbidden") return "FORBIDDEN · event consumed"

    if (event.type === "guard")
      return event.result
        ? "GUARD PASSED · selection not observed"
        : "GUARD REJECTED"

    return "OBSERVED"
  }

  return "NOT OBSERVED"
}

/** Transitions selected in the most recent settled step of the latest actor. */
export function latestTransitionBatch(
  graph: GraphModel,
  records: readonly InspectionEvent[],
): readonly string[] {
  const root = graph.nodes.find((node) => node.parent === undefined)

  if (!root) return []
  let actorId: string | undefined
  let previousBoundary = -1
  let latestBoundary = -1

  records.forEach((item, index) => {
    if (!item.snapshot?.active.includes(root.id)) return

    if (actorId === item.actorId) previousBoundary = latestBoundary
    else {
      actorId = item.actorId
      previousBoundary = -1
    }

    latestBoundary = index
  })

  if (latestBoundary < 0 || actorId === undefined) return []

  return [
    ...new Set(
      records
        .slice(previousBoundary + 1, latestBoundary + 1)
        .flatMap((item) =>
          item.actorId === actorId &&
          item.type === "transition" &&
          item.transitionId
            ? [item.transitionId]
            : [],
        ),
    ),
  ]
}
