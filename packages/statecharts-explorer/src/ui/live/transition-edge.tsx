import {
  BaseEdge,
  EdgeLabelRenderer,
  type EdgeProps,
  type EdgeTypes,
} from "@xyflow/react"
import { transitionText } from "../graph-layout.js"
import { roundedOrthogonalPath } from "./route-path.js"
import type { FlowTransition } from "./types.js"

function TransitionEdge({
  id,
  data,
  selected,
  markerEnd,
}: EdgeProps<FlowTransition>) {
  const points = data?.route.points ?? []
  const path = roundedOrthogonalPath(points)
  const label = data?.route.label
  const text = data ? transitionText(data.route.transition) : undefined
  const accessible = text
    ? [text.event, ...text.detail].join(" · ")
    : "Transition"

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        style={{
          stroke: !data
            ? undefined
            : data.highlighted
              ? data.palette.highlighted
              : data.decision === "GUARD REJECTED"
                ? data.palette.rejected
                : selected || data.selected
                  ? data.palette.selected
                  : data.palette.edge,
          strokeWidth: data?.highlighted ? 3.2 : 1.5,
          strokeLinecap: "round",
          strokeLinejoin: "round",
        }}
      />
      {label && text && (
        <EdgeLabelRenderer>
          <button
            type="button"
            className={`rw-transition-label nodrag nopan ${data?.highlighted ? "is-highlighted" : ""} ${selected || data?.selected ? "is-selected" : ""}`}
            style={{
              position: "absolute",
              left: label.x,
              top: label.y,
              width: label.width,
              height: label.height,
            }}
            aria-label={accessible}
            title={accessible}
            onClick={(event) => {
              event.stopPropagation()
              data?.onSelect({ type: "edge", id: data.route.transition.id })
            }}
          >
            <strong>{text.event}</strong>
            {text.detail.map((line, index) => (
              <small key={`${index}-${line}`}>{line}</small>
            ))}
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  )
}

export const edgeTypes: EdgeTypes = { transition: TransitionEdge }
