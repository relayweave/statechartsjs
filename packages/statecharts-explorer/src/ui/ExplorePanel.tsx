import { Check, X } from "lucide-react"
import type { ReactElement } from "react"
import type { ExplorerMachine } from "../model/types.js"
import type { TimelineClock } from "../motion/clock.js"
import { exploreProgress } from "../motion/frame.js"
import { eventName } from "../motion/ops.js"
import type { MotionScene } from "../motion/scene.js"
import type { Timeline } from "../motion/timeline.js"
import { useClockState } from "./motion-hooks.js"

export type ExploreMode = "flood" | "sequence"

const modes: readonly { id: ExploreMode; label: string }[] = [
  { id: "flood", label: "All at once" },
  { id: "sequence", label: "One at a time" },
]

/** Transitions that change configuration: targeted, not forbidden. */
export function realEdges(machine: ExplorerMachine): string[] {
  return machine.graph.edges
    .filter((edge) => !edge.forbidden && edge.targets.length > 0)
    .map((edge) => edge.id)
}

function Stat(props: {
  readonly label: string
  readonly value: number
  readonly of: number
  readonly tone: "path" | "success" | "disruption"
}): ReactElement {
  return (
    <div className="rx-stat">
      <span>{props.label}</span>
      <strong>
        {props.value}
        <small> / {props.of}</small>
      </strong>
      <i>
        <b
          className={`tone-${props.tone}`}
          style={{
            width: `${props.of ? Math.round((props.value / props.of) * 100) : 0}%`,
          }}
        />
      </i>
    </div>
  )
}

export function ExplorePanel(props: {
  readonly clock: TimelineClock
  readonly timeline: Timeline
  readonly mode: ExploreMode
  readonly machine: ExplorerMachine
  readonly scene: MotionScene
  readonly onMode: (mode: ExploreMode) => void
  readonly onExit: () => void
}): ReactElement {
  const { timeline, machine, scene } = props
  const timeMs = useClockState(props.clock, (state) => state.timeMs)
  const progress = exploreProgress(timeline, timeMs)
  const leaves = [...scene.resting]
  const edges = realEdges(machine)
  const disruptions = edges.filter(
    (id) => machine.analysis.edgeKinds[id] === "disruption",
  )
  const endings = machine.analysis.endings
  const reachedEndings = new Set(progress.endings.map((ending) => ending.node))
  const byId = scene.nodes
  const label = (id: string) => byId.get(id)?.key ?? id
  const fullName = (id: string) =>
    id.startsWith(`${scene.rootId}.`) ? id.slice(scene.rootId.length + 1) : id
  const never = progress.finished
    ? leaves.filter(
        (id) => !scene.finals.has(id) && !(progress.visits.get(id) ?? 0),
      )
    : []
  const untraversed = progress.finished
    ? machine.graph.edges.filter(
        (edge) =>
          edges.includes(edge.id) &&
          !progress.traversed.has(edge.id) &&
          !never.some((id) => edge.targets.includes(id)),
      )
    : []

  return (
    <div className="rx-explore-panel">
      <header>
        <strong>Exploring</strong>
        <button
          type="button"
          className="rx-icon-button"
          aria-label="Exit explore"
          onClick={props.onExit}
        >
          <X size={14} />
        </button>
      </header>
      <div className="rx-segmented" role="group" aria-label="Exploration mode">
        {modes.map((mode) => (
          <button
            key={mode.id}
            type="button"
            aria-pressed={props.mode === mode.id}
            onClick={() => props.onMode(mode.id)}
          >
            {mode.label}
          </button>
        ))}
      </div>
      <div className="rx-stats">
        <Stat
          label="States reached"
          value={leaves.filter((id) => progress.visits.get(id)).length}
          of={leaves.length}
          tone="path"
        />
        <Stat
          label="Transitions taken"
          value={edges.filter((id) => progress.traversed.has(id)).length}
          of={edges.length}
          tone="path"
        />
        <Stat
          label="Endings reached"
          value={
            endings.filter((ending) => reachedEndings.has(ending.id)).length
          }
          of={endings.length}
          tone="success"
        />
        <Stat
          label="Disruptions fired"
          value={disruptions.filter((id) => progress.traversed.has(id)).length}
          of={disruptions.length}
          tone="disruption"
        />
      </div>
      <section className="rx-explore-rows">
        <h3>
          {props.mode === "sequence"
            ? "Paths · one at a time"
            : "Branches · all at once"}
        </h3>
        {props.mode === "sequence"
          ? machine.analysis.paths.map((path, index) => {
              const span = timeline.spans[index]
              const status = !span
                ? "queued"
                : timeMs >= span.t1
                  ? "done"
                  : timeMs >= span.t0
                    ? "running"
                    : "queued"
              const fill =
                status === "running" && span
                  ? ((timeMs - span.t0) / (span.t1 - span.t0)) * 100
                  : 0

              return (
                <div key={path.id} className={`rx-explore-row is-${status}`}>
                  <i style={{ width: `${Math.round(fill)}%` }} />
                  <span className="rx-row-icon">
                    {status === "done" && <Check size={10} strokeWidth={3.5} />}
                  </span>
                  <span className="rx-row-text">
                    <strong>{path.name}</strong>
                    <small>
                      {status === "done"
                        ? "Explored"
                        : status === "running"
                          ? "Exploring…"
                          : "Queued"}
                    </small>
                  </span>
                  <span className={`rx-ending-badge tone-${path.endingTone}`}>
                    {path.endingLabel}
                  </span>
                </div>
              )
            })
          : [
              ...endings.map((ending) => {
                const hit = progress.endings.find(
                  (item) => item.node === ending.id,
                )

                return (
                  <div
                    key={ending.id}
                    className={`rx-explore-row ${hit ? `is-done tone-${ending.tone}` : "is-queued"}`}
                  >
                    <span className="rx-row-icon">
                      {hit && <Check size={10} strokeWidth={3.5} />}
                    </span>
                    <span className="rx-row-text">
                      <strong>{ending.label}</strong>
                      <small>
                        {hit ? `Reached via ${hit.via}` : "Not reached yet"}
                      </small>
                    </span>
                    <span className={`rx-ending-badge tone-${ending.tone}`}>
                      {hit ? `${(hit.t / 1000).toFixed(1)}s` : "—"}
                    </span>
                  </div>
                )
              }),
              ...timeline.loops.map((loop, index) => {
                const found = loop.t <= timeMs

                return (
                  <div
                    key={`loop-${index}`}
                    className={`rx-explore-row ${found ? "is-loop" : "is-queued"}`}
                  >
                    <span className="rx-row-icon" />
                    <span className="rx-row-text">
                      <strong>{loop.label}</strong>
                      <small>
                        {found
                          ? "Cycle found · branch stops here"
                          : "Not found yet"}
                      </small>
                    </span>
                    <span className="rx-loop-badge">loop</span>
                  </div>
                )
              }),
            ]}
      </section>
      {progress.finished && (never.length > 0 || untraversed.length > 0) && (
        <section className="rx-never-callout">
          <strong>Not on any route to an ending</strong>
          {never.map((id) => {
            const via = machine.graph.edges
              .filter((edge) => edge.targets.includes(id))
              .map(eventName)

            return (
              <code key={id}>
                {fullName(id)}
                {via.length ? ` · via ${[...new Set(via)].join(", ")}` : ""}
              </code>
            )
          })}
          {untraversed.length > 0 && (
            <code>
              {[
                ...new Set(
                  untraversed.map(
                    (edge) =>
                      `${eventName(edge)} (${label(edge.source)} → ${edge.targets.map(label).join(", ")})`,
                  ),
                ),
              ].join(" · ")}
            </code>
          )}
          <small>No route to an ending passes through them.</small>
        </section>
      )}
    </div>
  )
}
