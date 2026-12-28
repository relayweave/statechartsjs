import type { ExplorerMachine } from "./types.js"

export interface TransitionCoverage {
  /** Transitions a scenario could take: every graph edge that is not forbidden. */
  readonly total: number
  /** Transition ids some recorded scenario takes, in graph order. */
  readonly covered: readonly string[]
  /** Transition ids no recorded scenario takes, in graph order. */
  readonly uncovered: readonly string[]
}

/**
 * Which graph transitions the recorded scenarios take. Independent of the
 * analysed routes, so a branch omitted from them stays reviewable.
 */
export function transitionCoverage(
  machine: Pick<ExplorerMachine, "graph" | "scenarios">,
): TransitionCoverage {
  const taken = new Set(
    machine.scenarios.flatMap((scenario) =>
      scenario.status === "recorded" ? scenario.edgeIds : [],
    ),
  )
  const covered: string[] = []
  const uncovered: string[] = []

  for (const edge of machine.graph.edges) {
    if (edge.forbidden) continue
    ;(taken.has(edge.id) ? covered : uncovered).push(edge.id)
  }

  return {
    total: covered.length + uncovered.length,
    covered,
    uncovered,
  }
}
