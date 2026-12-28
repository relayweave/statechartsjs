import { Handle, Position, type NodeProps, type NodeTypes } from "@xyflow/react"
import { graphMetrics, transitionText } from "../graph-layout.js"
import type { FlowStateNode } from "./types.js"

function StateNode({ data, selected }: NodeProps<FlowStateNode>) {
  const { node, ports, inlineTransitions } = data.state
  const handlers = inlineTransitions
  const kind = node.type.toLowerCase()

  return (
    <div
      className={`rw-state ${data.container ? "rw-container" : "rw-leaf"} ${kind === "parallel" ? "rw-parallel" : ""} ${data.active ? "is-active" : ""} ${selected || data.selected ? "is-selected" : ""} ${kind === "final" ? "is-final" : ""} ${kind === "history" || node.history !== undefined ? "is-history" : ""}`}
    >
      {ports.map((port) => (
        <Handle
          key={port.id}
          id={port.id}
          type={port.type}
          position={
            {
              NORTH: Position.Top,
              EAST: Position.Right,
              SOUTH: Position.Bottom,
              WEST: Position.Left,
            }[port.side]
          }
          className="rw-port"
          style={{
            left: port.x,
            top: port.y,
            transform: "translate(-50%, -50%)",
          }}
        />
      ))}
      {/* Clicks on this node's buttons bubble to React Flow's `onNodeClick`, which selects the node once. */}
      <button
        type="button"
        className="rw-state-header"
        aria-label={`Select ${node.type} state ${node.key}`}
      >
        <span className={`rw-state-marker ${kind}`} aria-hidden="true">
          {kind === "final"
            ? "●"
            : kind === "history" || node.history !== undefined
              ? "◉"
              : data.initial
                ? "▶"
                : data.active
                  ? "●"
                  : "○"}
        </span>
        <span className="rw-state-heading">
          <strong>{node.key}</strong>
          <small>
            {node.type}
            {data.initial ? " · INITIAL" : ""}
          </small>
        </span>
        {node.invokes.length > 0 && (
          <span
            className="rw-service-label"
            title={node.invokes
              .map((invoke) => `${invoke.id}: ${invoke.src}`)
              .join("\n")}
          >
            {node.invokes.length} service{node.invokes.length === 1 ? "" : "s"}
          </span>
        )}
      </button>
      {(node.historyTarget || node.history !== undefined) && (
        <div
          className="rw-state-meta"
          title={
            node.historyTarget
              ? `History default target: ${node.historyTarget}`
              : "History state"
          }
        >
          HISTORY{node.historyTarget ? ` · default ${node.historyTarget}` : ""}
        </div>
      )}
      {node.invokes.slice(0, graphMetrics.maxServiceRows).map((invoke) => (
        <button
          type="button"
          className="rw-inline-row rw-service-row"
          title={`${invoke.id} · ${invoke.src}`}
          key={invoke.id}
        >
          <span>SERVICE</span>
          {invoke.src}
        </button>
      ))}
      {handlers.slice(0, graphMetrics.maxInlineRows).map((edge) => {
        const text = transitionText(edge)
        const targets = edge.targets.map(
          (target) => data.stateNames.get(target) ?? target,
        )
        const source = data.stateNames.get(edge.source) ?? edge.source
        const summary =
          targets.length > 0
            ? `→ ${targets.join(", ")}`
            : edge.forbidden
              ? "event consumed"
              : "targetless"
        const metadata = [
          `source: ${source} [${edge.source}]`,
          ...text.detail,
          `decision: ${data.decisions.get(edge.id) ?? "NOT OBSERVED"}`,
        ].join(" · ")

        return (
          <button
            type="button"
            className="rw-inline-row"
            title={metadata}
            // The visual row puts kind, event and summary in separate boxes;
            // spell them out so the accessible name keeps them apart.
            aria-label={`${edge.forbidden ? "FORBID" : "HANDLER"} ${text.event} ${summary}`}
            key={edge.id}
            onClick={(event) => {
              event.stopPropagation()
              data.onSelect({ type: "edge", id: edge.id })
            }}
          >
            <span>{edge.forbidden ? "FORBID" : "HANDLER"}</span>
            {text.event}
            <small>{summary}</small>
          </button>
        )
      })}
      {(handlers.length > graphMetrics.maxInlineRows ||
        node.invokes.length > graphMetrics.maxServiceRows) && (
        <button type="button" className="rw-inline-row rw-overflow">
          +
          {Math.max(0, handlers.length - graphMetrics.maxInlineRows) +
            Math.max(0, node.invokes.length - graphMetrics.maxServiceRows)}{" "}
          more · select state for metadata
        </button>
      )}
    </div>
  )
}

export const nodeTypes: NodeTypes = { state: StateNode }
