import { Pause, Play, RotateCcw } from "lucide-react"
import type { ReactElement } from "react"
import type { TokenStyle } from "../model/types.js"
import type { TimelineClock } from "../motion/clock.js"
import type { Timeline } from "../motion/timeline.js"
import { useClockState } from "./motion-hooks.js"

export interface BarCaption {
  readonly event: string
  readonly detail: string
  readonly tone: "default" | "disruption" | "done" | "muted" | "warning"
}
export interface BarMarker {
  readonly label: string
  readonly t0: number
  readonly t1: number
  readonly disruption: boolean
  readonly ignored: boolean
}

const tokenStyles: readonly { id: TokenStyle; label: string }[] = [
  { id: "dot", label: "Dot" },
  { id: "comet", label: "Comet" },
  { id: "chip", label: "Event chip" },
]

const clockLabel = (ms: number) =>
  `${Math.floor(ms / 1000)}.${Math.floor((ms % 1000) / 100)}s`

export function ScenarioBar(props: {
  readonly clock: TimelineClock
  readonly timeline: Timeline | null
  readonly kind: "travel" | "explore"
  readonly markers: readonly BarMarker[]
  readonly describe: (timeMs: number, playing: boolean) => BarCaption
  readonly emptyMessage: string
  readonly tokenStyle: TokenStyle
  readonly keepTrail: boolean
  readonly onTokenStyle: (style: TokenStyle) => void
  readonly onKeepTrail: (keep: boolean) => void
}): ReactElement {
  const { clock, timeline, kind } = props
  const timeMs = useClockState(clock, (state) => state.timeMs)
  const playing = useClockState(clock, (state) => state.playing)
  const speed = useClockState(clock, (state) => state.speed)
  const caption = props.describe(timeMs, playing)
  const total = timeline?.totalMs ?? 0
  const explore = kind === "explore"
  const playText = playing
    ? "Pause"
    : timeMs > 0 && timeMs < total
      ? "Resume"
      : "Explore"

  return (
    <section className="rx-scenario-bar" aria-label="Scenario playback">
      <div className="rx-transport">
        <button
          type="button"
          aria-label="Restart"
          disabled={!timeline}
          onClick={() => clock.restart()}
        >
          <RotateCcw size={14} />
        </button>
        <button
          type="button"
          className={`rx-play-button ${explore ? "is-wide" : ""}`}
          aria-label={
            explore ? undefined : playing ? "Pause scenario" : "Play scenario"
          }
          disabled={!timeline}
          onClick={() => clock.toggle()}
        >
          {playing ? <Pause size={15} /> : <Play size={15} />}
          {explore && playText}
        </button>
        <button
          type="button"
          className="rx-speed-button"
          aria-label="Playback speed"
          onClick={() => clock.cycleSpeed()}
        >
          {speed}×
        </button>
      </div>
      <div className={`rx-caption tone-${caption.tone}`}>
        <strong>{caption.event}</strong>
        {caption.detail && <small>{caption.detail}</small>}
      </div>
      {timeline ? (
        <div className="rx-scrubber">
          <input
            type="range"
            min={0}
            max={total}
            step={1}
            value={Math.round(timeMs)}
            aria-label="Scrub timeline"
            onChange={(event) => {
              clock.pause()
              clock.seek(Number(event.target.value))
            }}
          />
          {props.markers.length > 0 && (
            <div
              className="rx-timeline"
              role="group"
              aria-label="Scenario steps"
            >
              {props.markers.map((marker, index) => (
                <button
                  key={index}
                  type="button"
                  className={[
                    "rx-step-marker",
                    index === 0 && "is-start",
                    timeMs >= marker.t1 && "is-visited",
                    timeMs >= marker.t0 && timeMs < marker.t1 && "is-current",
                    marker.disruption && "is-disruption",
                    marker.ignored && "is-ignored",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  style={{ left: `${(marker.t0 / Math.max(1, total)) * 100}%` }}
                  aria-label={`Step ${index}: ${marker.label}${marker.ignored ? " (ignored: no transition)" : ""}`}
                  title={
                    marker.ignored
                      ? `${marker.label}: ignored, no transition`
                      : marker.label
                  }
                  onClick={() => {
                    clock.pause()
                    clock.seek(marker.t0)
                  }}
                />
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="rx-no-scenario">{props.emptyMessage}</div>
      )}
      <span className="rx-clock" aria-label="Playback time">
        {clockLabel(timeMs)}
      </span>
      {!explore && (
        <div className="rx-token-controls">
          <div className="rx-segmented" role="group" aria-label="Token style">
            {tokenStyles.map((style) => (
              <button
                key={style.id}
                type="button"
                aria-pressed={props.tokenStyle === style.id}
                onClick={() => props.onTokenStyle(style.id)}
              >
                {style.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="rx-keep-trail"
            aria-pressed={props.keepTrail}
            onClick={() => props.onKeepTrail(!props.keepTrail)}
          >
            <span className="rx-toggle-check" aria-hidden="true">
              {props.keepTrail ? "✓" : ""}
            </span>
            Keep trail
          </button>
        </div>
      )}
      <span className="rx-sr-only" aria-live="polite" aria-atomic="true">
        {caption.event}
        {caption.detail ? `, ${caption.detail}` : ""}
      </span>
    </section>
  )
}
