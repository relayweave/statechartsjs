import { partialPath, pointAt, type XY } from "./geometry.js"
import type { DwellKind, Timeline, TimelineEnding } from "./timeline.js"

export type RingTone = "path" | "disruption" | "success" | "failure" | "neutral"

export interface FrameOptions {
  readonly parents: ReadonlyMap<string, string | undefined>
  /** Ring colour for each final state, from its ending's tone. */
  readonly finalTones: ReadonlyMap<string, "success" | "failure" | "neutral">
  /** Keep completed routes drawn; otherwise only the edge in flight. */
  readonly keepTrail: boolean
  /** Bursts on reaching a final state (Explore). */
  readonly bursts: boolean
  /** `prefers-reduced-motion`: highlight and caption only. */
  readonly reduced: boolean
}
export interface MotionToken {
  readonly key: string
  readonly at: XY
  /** Earlier points for the comet tail, nearest first. */
  readonly tail: readonly XY[]
  readonly disruption: boolean
  readonly label: string
}
export interface TrailSegment {
  readonly key: string
  readonly points: readonly XY[]
  readonly disruption: boolean
  readonly live: boolean
  /** An earlier path in sequential mode. */
  readonly faded: boolean
  readonly arrow: boolean
}
export interface NodeTransform {
  readonly scale: number
  readonly dx: number
}
export interface RingEffect {
  readonly key: string
  readonly node: string
  /** Outset in px. */
  readonly grow: number
  readonly opacity: number
  readonly tone: RingTone
}
export interface BurstEffect {
  readonly key: string
  readonly node: string
  /** Distance of the dots from the state's centre, in px. */
  readonly radius: number
  readonly opacity: number
  readonly tone: RingTone
}
export interface DwellBadge {
  readonly key: string
  readonly node: string
  readonly kind: Exclude<DwellKind, "idle">
  readonly progress: number
  /** Spinner rotation in degrees. */
  readonly spin: number
  readonly label?: string
}
export interface LoopBadge {
  readonly key: string
  readonly node: string
  readonly progress: number
}
export interface MotionCaption {
  readonly event: string
  readonly detail: string
  readonly disruption: boolean
}
export interface ExploreProgress {
  readonly visits: ReadonlyMap<string, number>
  /** Real (non-pseudo) edges that have started. */
  readonly traversed: ReadonlySet<string>
  readonly endings: readonly TimelineEnding[]
  /** Current path in sequential mode. */
  readonly currentTag: number
  readonly finished: boolean
}
export interface MotionFrame extends ExploreProgress {
  readonly timeMs: number
  /** Active states including ancestors. */
  readonly active: ReadonlySet<string>
  /** Latest arrival per state at or before T. */
  readonly arrivedBy: ReadonlyMap<
    string,
    { readonly disruption: boolean; readonly final: boolean }
  >
  readonly tokens: readonly MotionToken[]
  readonly trails: readonly TrailSegment[]
  /** Real edges with a token on them. */
  readonly hotEdges: ReadonlySet<string>
  readonly transforms: ReadonlyMap<string, NodeTransform>
  readonly rings: readonly RingEffect[]
  readonly bursts: readonly BurstEffect[]
  readonly dwells: readonly DwellBadge[]
  readonly loops: readonly LoopBadge[]
  readonly caption: MotionCaption | null
  /** In-flight real moves. */
  readonly inFlight: number
}

const cometDots = 9
const cometSpacing = 0.035
const popMs = 360
const shakeMs = 480
const ringMs = 800
const finalRingMs = 850
const burstMs = 900
const loopRevealMs = 300
const effectWindowMs = 900

const easeOut = (progress: number) => 1 - (1 - progress) ** 3

/** Visit counts, traversed edges and endings at T — the inputs to Explore's stats. */
export function exploreProgress(
  timeline: Timeline,
  timeMs: number,
): ExploreProgress {
  const visits = new Map<string, number>()

  for (const arrival of timeline.arrivals)
    if (arrival.t <= timeMs)
      visits.set(arrival.node, (visits.get(arrival.node) ?? 0) + 1)
  const traversed = new Set<string>()

  for (const move of timeline.moves)
    if (!move.pseudo && move.t0 <= timeMs) traversed.add(move.edgeId)
  let currentTag = 0

  for (const span of timeline.spans)
    if (timeMs >= span.t0) currentTag = span.tag

  return {
    visits,
    traversed,
    endings: timeline.endings.filter((ending) => ending.t <= timeMs),
    currentTag,
    finished: timeMs >= timeline.endMs,
  }
}

/** The last event or the current service/timer wait at T, for the scenario bar. */
export function captionAt(
  timeline: Timeline,
  timeMs: number,
): MotionCaption | null {
  let move = null

  for (const item of timeline.moves)
    if (!item.pseudo && item.t0 <= timeMs && (!move || item.t0 >= move.t0))
      move = item
  const flying = timeline.moves.some(
    (item) => !item.pseudo && item.t0 <= timeMs && timeMs < item.t1,
  )
  const dwell = flying
    ? undefined
    : timeline.dwells.findLast(
        (item) =>
          item.caption !== undefined && item.t0 <= timeMs && timeMs < item.t1,
      )

  if (dwell && (!move || dwell.t0 >= move.t0))
    return {
      event: dwell.caption!,
      detail: dwell.detail ?? "",
      disruption: false,
    }

  return move
    ? { event: move.label, detail: move.detail, disruption: move.disruption }
    : null
}

/** Everything drawn at time T. Pure: the same timeline and T always give the same frame. */
export function frameAt(
  timeline: Timeline,
  timeMs: number,
  options: FrameOptions,
): MotionFrame {
  const progress = exploreProgress(timeline, timeMs)
  const containers = new Set<string>()

  for (const parent of options.parents.values())
    if (parent !== undefined) containers.add(parent)
  const active = new Set<string>()

  for (const stay of timeline.stays)
    if (stay.t0 <= timeMs && timeMs < stay.t1) active.add(stay.node)

  for (const node of active) {
    let parent = options.parents.get(node)

    while (parent !== undefined) {
      active.add(parent)
      parent = options.parents.get(parent)
    }
  }

  const arrivedBy = new Map<string, { disruption: boolean; final: boolean }>()
  const recent = new Map<string, Timeline["arrivals"][number]>()

  for (const arrival of timeline.arrivals) {
    if (arrival.t > timeMs) continue
    arrivedBy.set(arrival.node, {
      disruption: arrival.disruption,
      final: arrival.final,
    })

    if (timeMs - arrival.t < effectWindowMs) recent.set(arrival.node, arrival)
  }

  const tokens: MotionToken[] = []
  const trails: TrailSegment[] = []
  const hotEdges = new Set<string>()
  let inFlight = 0

  timeline.moves.forEach((move, index) => {
    if (move.t0 > timeMs) return
    const fraction = Math.min(1, (timeMs - move.t0) / (move.t1 - move.t0))
    const live = fraction < 1

    if (live && !move.pseudo) {
      hotEdges.add(move.edgeId)
      inFlight += 1
    }

    if (options.reduced) return

    if (live) {
      const tail: XY[] = []

      for (let dot = 1; dot <= cometDots; dot += 1) {
        const earlier = fraction - dot * cometSpacing

        if (earlier < 0) break
        tail.push(pointAt(move.points, earlier))
      }

      tokens.push({
        key: `token-${index}`,
        at: pointAt(move.points, fraction),
        tail,
        disruption: move.disruption,
        label: move.label,
      })
    }

    if (!live && !options.keepTrail) return
    trails.push({
      key: `trail-${index}`,
      points: partialPath(move.points, fraction),
      disruption: move.disruption,
      live,
      faded: move.tag < progress.currentTag,
      arrow: !live && !move.pseudo,
    })
  })

  const transforms = new Map<string, NodeTransform>()
  const rings: RingEffect[] = []
  const bursts: BurstEffect[] = []

  if (!options.reduced) {
    for (const [node, arrival] of recent) {
      if (containers.has(node)) continue
      const elapsed = timeMs - arrival.t
      const pop = Math.min(1, elapsed / popMs)
      const shake = Math.min(1, elapsed / shakeMs)
      const scale = 1 + (arrival.final ? 0.12 : 0.08) * Math.sin(Math.PI * pop)
      const dx = arrival.disruption
        ? 5 * Math.sin(6 * Math.PI * shake) * (1 - shake)
        : 0

      if (pop < 1 || (arrival.disruption && shake < 1))
        transforms.set(node, { scale, dx })
    }

    timeline.arrivals.forEach((arrival, index) => {
      if (containers.has(arrival.node) || arrival.t > timeMs) return
      const tone: RingTone = arrival.final
        ? (options.finalTones.get(arrival.node) ?? "success")
        : arrival.disruption
          ? "disruption"
          : "path"
      const duration = arrival.final ? finalRingMs : ringMs
      const delays = arrival.final ? [0, 150, 300] : [0]

      for (const delay of delays) {
        const ring = (timeMs - arrival.t - delay) / duration

        if (ring < 0 || ring > 1) continue
        rings.push({
          key: `ring-${index}-${delay}`,
          node: arrival.node,
          grow: 4 + easeOut(ring) * (arrival.final ? 30 : 16),
          opacity: 0.6 * (1 - ring),
          tone,
        })
      }

      const burst = (timeMs - arrival.t) / burstMs

      if (options.bursts && arrival.final && burst <= 1)
        bursts.push({
          key: `burst-${index}`,
          node: arrival.node,
          radius: 20 + easeOut(burst) * 70,
          opacity: 1 - burst,
          tone,
        })
    })
  }

  const dwells: DwellBadge[] = options.reduced
    ? []
    : timeline.dwells.flatMap((dwell, index) =>
        dwell.kind !== "idle" && dwell.t0 <= timeMs && timeMs < dwell.t1
          ? [
              {
                key: `dwell-${index}`,
                node: dwell.node,
                kind: dwell.kind,
                progress: (timeMs - dwell.t0) / (dwell.t1 - dwell.t0),
                spin: Math.round((timeMs * 0.6) % 360),
                ...(dwell.label === undefined ? {} : { label: dwell.label }),
              },
            ]
          : [],
      )
  const loops = timeline.loops.flatMap((loop, index) =>
    loop.t <= timeMs
      ? [
          {
            key: `loop-${index}`,
            node: loop.node,
            progress: options.reduced
              ? 1
              : Math.min(1, (timeMs - loop.t) / loopRevealMs),
          },
        ]
      : [],
  )

  return {
    ...progress,
    timeMs,
    active,
    arrivedBy,
    tokens,
    trails,
    hotEdges,
    transforms,
    rings,
    bursts,
    dwells,
    loops,
    caption: captionAt(timeline, timeMs),
    inFlight,
  }
}
