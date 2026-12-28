import type { GraphModel, InspectionEvent } from "@relayweave/statecharts"
import { transitionText } from "../graph-layout.js"
import { describeDecision, formatValue } from "./decisions.js"
import type { GraphSelection } from "./types.js"

/**
 * A graph id for people: state ids are dotted paths already; transition ids are
 * JSON arrays of their parts (`["m.a","GO","event",0]`).
 */
function readableId(id: string): string {
  if (!id.startsWith("[")) return id

  try {
    const parts: unknown = JSON.parse(id)

    return Array.isArray(parts) ? parts.join(" · ") : id
  } catch {
    return id
  }
}

export function SelectedDetails({
  graph,
  selected,
  records,
  onSelect,
  onClose,
}: {
  readonly graph: GraphModel
  readonly selected: GraphSelection | null
  readonly records: readonly InspectionEvent[]
  readonly onSelect: (selection: GraphSelection) => void
  readonly onClose: () => void
}) {
  const state =
    selected?.type === "node"
      ? graph.nodes.find((node) => node.id === selected.id)
      : undefined
  const edge =
    selected?.type === "edge"
      ? graph.edges.find((item) => item.id === selected.id)
      : undefined

  if (!selected || (!state && !edge)) return null

  return (
    <aside className="rw-details" aria-label="Selection details">
      <header>
        <strong>
          {state ? `${state.type} · ${state.key}` : transitionText(edge!).event}
        </strong>
        <button type="button" onClick={onClose} aria-label="Clear selection">
          ×
        </button>
      </header>
      {state ? (
        <dl>
          <dt>Graph ID</dt>
          <dd>{readableId(state.id)}</dd>
          <dt>Parent</dt>
          <dd>{state.parent ? readableId(state.parent) : "root"}</dd>
          <dt>Initial child</dt>
          <dd>{state.initial ? readableId(state.initial) : "—"}</dd>
          <dt>Tags</dt>
          <dd>{state.tags.join(", ") || "—"}</dd>
          <dt>History</dt>
          <dd>{state.history ?? "—"}</dd>
          <dt>History target</dt>
          <dd>{state.historyTarget ? readableId(state.historyTarget) : "—"}</dd>
          <dt>Entry actions</dt>
          <dd>{state.entry.join(", ") || "—"}</dd>
          <dt>Exit actions</dt>
          <dd>{state.exit.join(", ") || "—"}</dd>
          <dt>Services</dt>
          <dd>
            {state.invokes.map(({ id, src }) => `${id}: ${src}`).join(" · ") ||
              "—"}
          </dd>
          <dt>Metadata</dt>
          <dd>{state.meta ? formatValue(state.meta) : "—"}</dd>
        </dl>
      ) : (
        <dl>
          <dt>Graph ID</dt>
          <dd>{readableId(edge!.id)}</dd>
          <dt>Source</dt>
          <dd>{readableId(edge!.source)}</dd>
          <dt>Targets</dt>
          <dd>{edge!.targets.map(readableId).join(", ") || "targetless"}</dd>
          <dt>Event</dt>
          <dd>{edge!.event}</dd>
          <dt>Kind</dt>
          <dd>
            {edge!.kind}
            {edge!.delay !== undefined ? ` · ${edge!.delay}` : ""}
            {edge!.invocationId ? ` · ${edge!.invocationId}` : ""}
          </dd>
          <dt>Forbidden</dt>
          <dd>{edge!.forbidden ? "yes · event consumed" : "no"}</dd>
          <dt>Guard</dt>
          <dd>{edge!.guard ?? "—"}</dd>
          <dt>Actions</dt>
          <dd>{edge!.actions.join(", ") || "—"}</dd>
          <dt>Order / reentry</dt>
          <dd>
            {edge!.order} · {edge!.reenter ? "reenter" : "no reentry"}
          </dd>
          <dt>Decision</dt>
          <dd>{describeDecision(edge!.id, records)}</dd>
        </dl>
      )}
      {state ? (
        <section
          className="rw-outgoing"
          aria-label={`${state.key} transitions`}
        >
          <strong>Transitions in this scope</strong>
          {graph.edges
            .filter((transition) => transition.source === state.id)
            .map((transition) => {
              const text = transitionText(transition)

              return (
                <button
                  type="button"
                  key={transition.id}
                  aria-label={`Select transition ${text.event} ${text.detail.join(" · ")}`}
                  onClick={() => onSelect({ type: "edge", id: transition.id })}
                >
                  {text.event}
                  {text.detail.length > 0
                    ? ` · ${text.detail.join(" · ")}`
                    : ""}{" "}
                  →{" "}
                  {transition.targets.map(readableId).join(", ") ||
                    (transition.forbidden ? "forbidden" : "targetless")}
                </button>
              )
            })}
        </section>
      ) : null}
    </aside>
  )
}
