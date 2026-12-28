import type { GraphModel, InspectionEvent } from "@relayweave/statecharts"
import { lazy, Suspense } from "react"
import { useIsClient } from "@/components/theme"

// React Flow, ELK and the graph styles load only where a diagram is drawn.
const GraphView = lazy(() => import("./graph-view"))

interface MachineDiagramProps {
  /** Anything with `getGraph()`: a machine or a running actor's machine. */
  machine: { getGraph(): GraphModel }
  /** Active state node ids to highlight, from `snapshot.active`. */
  active?: readonly string[]
  /** Inspection records that explain decisions and highlight the latest transitions. */
  records?: readonly InspectionEvent[]
  /** Draw a border and margin around the diagram. Turn it off inside another frame. */
  framed?: boolean
}

const noActive: readonly string[] = []

/**
 * The machine's compiled graph drawn by the explorer's renderer, never
 * hand-drawn. It renders in the browser only; the prerendered page holds an
 * empty frame of the same height.
 */
export function MachineDiagram({
  machine,
  active = noActive,
  records,
  framed = true,
}: MachineDiagramProps) {
  const client = useIsClient()
  const frame = <div className="h-72 bg-fd-card" aria-hidden="true" />

  return (
    <div
      className={
        framed
          ? "not-prose my-6 overflow-hidden rounded-xl border"
          : "not-prose mb-4 overflow-hidden rounded-lg border"
      }
    >
      {client ? (
        <Suspense fallback={frame}>
          <GraphView
            graph={machine.getGraph()}
            active={active}
            {...(records ? { records } : {})}
          />
        </Suspense>
      ) : (
        frame
      )}
    </div>
  )
}
