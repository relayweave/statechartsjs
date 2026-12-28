import type {
  EventObject,
  GraphModel,
  InspectionEvent,
} from "@relayweave/statecharts"
import { useCallback, useMemo, useState, useSyncExternalStore } from "react"
import { formatValue } from "./decisions.js"
import type { InspectionLog, InspectionRecorder } from "./recorder.js"
import { StatechartCanvas } from "./statechart-canvas.js"
import type { LiveTheme } from "./theme.js"
import type { GraphSelection } from "./types.js"

/** The part of an actor the inspector reads. Every `Actor` satisfies it. */
export interface InspectedActor<E extends EventObject> {
  getSnapshot(): {
    readonly value: unknown
    readonly status: "active" | "done" | "stopped" | "error"
    readonly active: readonly string[]
    readonly context: unknown
    can(event: E): boolean
  }
  subscribe(observer: () => void): { unsubscribe(): void }
  send(event: E): void
}

export interface ActorInspectorProps<E extends EventObject> {
  /** The actor to watch. The application owns its lifecycle; the inspector never starts or stops it. */
  readonly actor: InspectedActor<E>
  /** The graph of the machine the actor runs, `machine.getGraph()`. Keep the identity stable. */
  readonly graph: GraphModel
  /** The recorder passed to the actor as `inspect`. Without it the graph shows no decisions or history. */
  readonly recorder?: InspectionRecorder
  /**
   * Events to offer as buttons, each enabled only while the snapshot can accept it.
   * Leave it out and the inspector can only watch: it never calls `actor.send`.
   */
  readonly events?: readonly NoInfer<E>[]
  /** Show the actor's context as JSON. Default: `false`, because context often holds personal data. */
  readonly showContext?: boolean
  /**
   * Controlled selection of a state or transition in the graph, for hosts that show its
   * details elsewhere. Without it the inspector keeps the selection itself.
   */
  readonly selection?: {
    readonly selected: GraphSelection | null
    readonly onSelect: (selection: GraphSelection | null) => void
  }
  /** Label in the graph toolbar. Default: "Live · read only", or "Live · events enabled" with `events`. */
  readonly modeLabel?: string
  /**
   * Which records to list: `"decisions"` (default) or `"all"`, which adds entries, exits,
   * actions, snapshots and the other bookkeeping records, each with its raw ids.
   */
  readonly records?: "decisions" | "all"
  /** How many recent records to list. Default: 12. */
  readonly recent?: number
  readonly theme?: LiveTheme
  /** Height of the graph, in pixels or as a CSS length. */
  readonly height?: number | string
  readonly zoomOnScroll?: boolean
  readonly maxZoom?: number
}

const noopSubscribe = () => () => {}

const emptyLog: InspectionLog = { records: [], dropped: 0 }

const getEmptyLog = () => emptyLog

/** Types that describe what the actor decided; entry, exit and snapshot records are detail. */
const listedTypes: ReadonlySet<string> = new Set([
  "event",
  "guard",
  "transition",
  "transition-conflict",
  "no-transition",
  "forbidden",
  "service-start",
  "service-settle",
  "service-error",
  "service-stop",
  "timer-fire",
  "error",
  "completed",
  "restored",
  "stopped",
])

function stateLabel(value: unknown): string {
  if (typeof value === "string") return value

  if (value && typeof value === "object")
    return Object.entries(value)
      .map(([key, child]) => `${key}.${stateLabel(child)}`)
      .join(" · ")

  return String(value)
}

/** The raw ids a record carries, for the full listing. */
function recordIds(record: InspectionEvent): string {
  const ids = [record.nodeId, record.transitionId, record.invocationId].filter(
    (id) => id !== undefined,
  )

  return ids.length > 0 ? ids.join(" · ") : record.actorId
}

function recordSummary(
  record: InspectionEvent,
  edges: ReadonlyMap<string, GraphModel["edges"][number]>,
  nodes: ReadonlyMap<string, GraphModel["nodes"][number]>,
): string {
  const edge =
    record.transitionId === undefined
      ? undefined
      : edges.get(record.transitionId)

  if (edge) {
    const source = nodes.get(edge.source)?.key ?? edge.source
    const targets = edge.targets.map((id) => nodes.get(id)?.key ?? id)
    const guard = edge.guard ? ` [${edge.guard}]` : ""

    return `${source} ${edge.event}${guard} → ${targets.join(", ") || (edge.forbidden ? "forbidden" : "targetless")}`
  }

  if (
    record.type === "event" &&
    record.detail !== null &&
    typeof record.detail === "object" &&
    "accepted" in record.detail
  )
    return record.detail.accepted === true ? "accepted" : "not accepted"

  const subject = record.nodeId ?? record.invocationId

  return subject === undefined ? "" : (nodes.get(subject)?.key ?? subject)
}

/**
 * Watches a running actor: draws its compiled graph, highlights the active
 * configuration as the actor changes, and lists recent decisions from the
 * recorder. Read-only unless `events` is passed.
 */
export function ActorInspector<E extends EventObject>({
  actor,
  graph,
  recorder,
  events,
  selection,
  modeLabel,
  showContext = false,
  records: listing = "decisions",
  recent = 12,
  theme,
  height,
  zoomOnScroll,
  maxZoom,
}: ActorInspectorProps<E>) {
  const subscribe = useCallback(
    (notify: () => void) => {
      const subscription = actor.subscribe(notify)

      return () => subscription.unsubscribe()
    },
    [actor],
  )
  const getSnapshot = useCallback(() => actor.getSnapshot(), [actor])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const recorded = useSyncExternalStore(
    recorder?.subscribe ?? noopSubscribe,
    recorder?.getLog ?? getEmptyLog,
    recorder?.getLog ?? getEmptyLog,
  )
  const [ownSelected, setOwnSelected] = useState<GraphSelection | null>(null)
  const { selected, onSelect } = selection ?? {
    selected: ownSelected,
    onSelect: setOwnSelected,
  }
  const nodes = useMemo(
    () => new Map(graph.nodes.map((node) => [node.id, node])),
    [graph],
  )
  const edges = useMemo(
    () => new Map(graph.edges.map((edge) => [edge.id, edge])),
    [graph],
  )
  const matching = useMemo(
    () =>
      recorded.records.filter(
        (record) => listing === "all" || listedTypes.has(record.type),
      ),
    [recorded.records, listing],
  )
  const listed = useMemo(
    () => matching.slice(-recent).toReversed(),
    [matching, recent],
  )

  return (
    <section
      className="rw-inspector"
      data-theme={theme}
      aria-label={`Actor inspector: ${graph.id}`}
    >
      <div className="rw-inspector-head">
        <div role="status" aria-label="Active configuration">
          <span className="rw-inspector-label">State</span>
          <strong>{stateLabel(snapshot.value)}</strong>
        </div>
        <span className={`rw-status rw-status-${snapshot.status}`}>
          {snapshot.status}
        </span>
      </div>
      <StatechartCanvas
        graph={graph}
        active={snapshot.active}
        selected={selected}
        onSelect={onSelect}
        records={recorded.records}
        ariaLabel={`${graph.id} statechart`}
        modeLabel={
          modeLabel ?? (events ? "Live · events enabled" : "Live · read only")
        }
        {...(theme ? { theme } : {})}
        {...(height === undefined ? {} : { height })}
        {...(zoomOnScroll === undefined ? {} : { zoomOnScroll })}
        {...(maxZoom === undefined ? {} : { maxZoom })}
      />
      {events && events.length > 0 ? (
        <div
          className="rw-inspector-events"
          role="group"
          aria-label="Send event"
        >
          {events.map((event) => (
            <button
              key={JSON.stringify(event)}
              type="button"
              title={JSON.stringify(event)}
              disabled={snapshot.status !== "active" || !snapshot.can(event)}
              onClick={() => actor.send(event)}
            >
              {event.type}
            </button>
          ))}
        </div>
      ) : null}
      {showContext ? (
        <pre className="rw-inspector-context" aria-label="Context">
          {formatValue(snapshot.context, 2)}
        </pre>
      ) : null}
      {recorder ? (
        <div className="rw-records">
          <div className="rw-records-head">
            <strong>Recent records</strong>
            <span>
              {recorded.records.length} kept
              {recorded.dropped > 0 ? ` · ${recorded.dropped} dropped` : ""}
            </span>
            <button type="button" onClick={() => recorder.clear()}>
              Clear
            </button>
          </div>
          {listed.length === 0 ? (
            <p className="rw-records-empty">
              {listing === "all"
                ? "No records yet."
                : recorded.records.length === 0
                  ? "No decisions recorded yet."
                  : `No decisions recorded yet. ${recorded.records.length} other ${recorded.records.length === 1 ? "record is" : "records are"} kept; pass records="all" to list them.`}
            </p>
          ) : (
            <ol aria-label="Recent inspection records">
              {listed.map((record) => (
                <li
                  key={`${record.actorId}-${record.sequence}`}
                  data-type={record.type}
                >
                  <b>{record.type}</b>
                  {record.event ? <code>{record.event.type}</code> : null}
                  <span>
                    {listing === "all"
                      ? recordIds(record)
                      : recordSummary(record, edges, nodes)}
                  </span>
                  {listing === "all" && record.detail !== undefined ? (
                    <code className="rw-detail">
                      {formatValue(record.detail)}
                    </code>
                  ) : null}
                  {typeof record.result === "boolean" ? (
                    <em className={record.result ? "rw-pass" : "rw-reject"}>
                      {record.result ? "guard passed" : "guard rejected"}
                    </em>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
        </div>
      ) : null}
    </section>
  )
}
