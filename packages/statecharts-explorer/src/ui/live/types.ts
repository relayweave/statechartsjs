import type { Edge, Node } from "@xyflow/react"
import type { LayoutState, LayoutTransition } from "../graph-layout.js"
import type { LivePalette } from "./theme.js"

export type GraphSelection = {
  readonly type: "node" | "edge"
  readonly id: string
}

export type StateData = {
  readonly state: LayoutState
  readonly active: boolean
  readonly initial: boolean
  readonly container: boolean
  readonly selected: boolean
  readonly stateNames: ReadonlyMap<string, string>
  readonly onSelect: (selection: GraphSelection) => void
  readonly decisions: ReadonlyMap<string, string>
}

export type TransitionData = {
  readonly route: LayoutTransition
  readonly selected: boolean
  readonly highlighted: boolean
  readonly decision: string
  readonly palette: LivePalette
  readonly onSelect: (selection: GraphSelection) => void
}

export type FlowStateNode = Node<StateData, "state">
export type FlowTransition = Edge<TransitionData, "transition">
