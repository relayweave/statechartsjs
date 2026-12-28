import type { GraphModel } from "@relayweave/statecharts"
import {
  StatechartCanvas,
  type GraphSelection,
  type StatechartCanvasProps,
} from "@relayweave/statecharts-explorer/ui"
import "@relayweave/statecharts-explorer/ui/live.css"
import { useState } from "react"
import { useSiteTheme } from "@/components/theme"

export interface GraphViewProps extends Pick<
  StatechartCanvasProps,
  "active" | "records" | "highlightedTransitions"
> {
  graph: GraphModel
}

/**
 * The explorer package's real graph canvas, themed for the site. This module
 * pulls in React Flow and ELK, so load it only through `React.lazy` in the browser.
 */
export default function GraphView({ graph, ...props }: GraphViewProps) {
  const [selected, setSelected] = useState<GraphSelection | null>(null)

  return (
    <StatechartCanvas
      {...props}
      graph={graph}
      selected={selected}
      onSelect={setSelected}
      theme={useSiteTheme()}
      ariaLabel={`${graph.id} statechart`}
      modeLabel="Compiled graph · drag to pan"
      zoomOnScroll={false}
      maxZoom={1}
      // 0.7 keeps state names near 11px while three or four states still fit the column.
      minFitZoom={0.7}
      fitHeight={{ min: 200, max: 560 }}
    />
  )
}
