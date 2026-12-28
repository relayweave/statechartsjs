import { pathLength, type XY } from "./geometry.js"

export type DwellKind = "idle" | "service" | "timer"

/** A token travels `points` and arrives at state `to`. */
export interface MoveOp {
  /** Graph edge id, or a pseudo key such as `start`. */
  readonly move: string
  readonly to: string
  readonly points: readonly XY[]
  /** Full event name for captions and event chips. */
  readonly label: string
  /** `source → target` for captions. */
  readonly detail: string
  /** States whose stay ends when this move starts. */
  readonly exits?: readonly string[]
  /** Start markers, region entry and history restores: animated, never labelled or counted. */
  readonly pseudo?: boolean
  readonly disruption?: boolean
  /** The branch re-entered a state already on its route and stops here. */
  readonly loop?: boolean
}
export interface DwellOp {
  readonly dwell: string
  /** Display duration, already compressed for playback. */
  readonly ms: number
  readonly kind: DwellKind
  /** Badge text, e.g. the real timer delay (`15s`). */
  readonly label?: string
  readonly caption?: string
  readonly detail?: string
}
/**
 * Branches start together. With `join` they are regions of that parallel state and the timeline
 * continues once every branch is done; without it they are independent routes that end the sequence.
 */
export interface ForkOp {
  readonly fork: readonly (readonly MotionOp[])[]
  readonly join?: string
}
/** Records when a numbered step (e.g. a recorded scenario step) starts and completes. */
export interface GroupOp {
  readonly group: number
  readonly ops: readonly MotionOp[]
}
/** The branch reached the ending `end`. */
export interface EndOp {
  readonly end: string
  readonly via: string
}
export type MotionOp = MoveOp | DwellOp | ForkOp | GroupOp | EndOp

export interface TimelineMove {
  readonly edgeId: string
  readonly points: readonly XY[]
  readonly t0: number
  readonly t1: number
  readonly to: string
  readonly label: string
  readonly detail: string
  readonly disruption: boolean
  readonly pseudo: boolean
  readonly loop: boolean
  readonly tag: number
}
export interface TimelineArrival {
  readonly node: string
  readonly t: number
  readonly disruption: boolean
  readonly final: boolean
  readonly tag: number
}
export interface TimelineStay {
  readonly node: string
  readonly t0: number
  readonly t1: number
  readonly tag: number
}
export interface TimelineDwell {
  readonly node: string
  readonly t0: number
  readonly t1: number
  readonly kind: DwellKind
  readonly label?: string
  readonly caption?: string
  readonly detail?: string
  readonly tag: number
}
export interface TimelineLoop {
  readonly node: string
  readonly t: number
  readonly label: string
  readonly tag: number
}
export interface TimelineSpan {
  readonly tag: number
  readonly t0: number
  readonly t1: number
}
export interface TimelineEnding {
  readonly node: string
  readonly t: number
  readonly via: string
  readonly tag: number
}
export interface TimelineGroup {
  readonly id: number
  readonly t0: number
  readonly t1: number
}
export interface Timeline {
  readonly moves: readonly TimelineMove[]
  readonly arrivals: readonly TimelineArrival[]
  readonly stays: readonly TimelineStay[]
  readonly dwells: readonly TimelineDwell[]
  readonly loops: readonly TimelineLoop[]
  /** One per path in sequential mode. */
  readonly spans: readonly TimelineSpan[]
  readonly endings: readonly TimelineEnding[]
  readonly groups: readonly TimelineGroup[]
  /** When the last op completes. */
  readonly endMs: number
  /** `endMs` plus a hold so the final effects can finish. */
  readonly totalMs: number
}
export interface TimelineOptions {
  /** Token speed in flow px per ms. */
  readonly speed: number
  readonly minMoveMs: number
  /** Long routes around the layout are clamped so one edge never stalls playback. */
  readonly maxMoveMs: number
  /** Final states: rings on arrival, and they stay active when a branch ends. */
  readonly finals: ReadonlySet<string>
  /** States that can be active (leaves); arrivals elsewhere open no stay. */
  readonly resting: ReadonlySet<string>
  readonly tailMs: number
  /** How long a non-final state stays lit after an independent branch ends. */
  readonly branchFadeMs?: number
}

interface Output {
  moves: TimelineMove[]
  arrivals: TimelineArrival[]
  stays: TimelineStay[]
  dwells: TimelineDwell[]
  loops: TimelineLoop[]
  spans: TimelineSpan[]
  endings: TimelineEnding[]
  groups: TimelineGroup[]
}

const defaultBranchFadeMs = 900

function close(
  active: Map<string, number>,
  node: string,
  t: number,
  tag: number,
  out: Output,
): void {
  const since = active.get(node)

  if (since === undefined) return
  out.stays.push({ node, t0: since, t1: t, tag })
  active.delete(node)
}

function run(
  ops: readonly MotionOp[],
  start: number,
  active: Map<string, number>,
  tag: number,
  out: Output,
  options: TimelineOptions,
): number {
  let t = start

  for (const op of ops) {
    if ("move" in op) {
      for (const node of op.exits ?? []) close(active, node, t, tag, out)
      const t1 =
        t +
        Math.min(
          options.maxMoveMs,
          Math.max(options.minMoveMs, pathLength(op.points) / options.speed),
        )
      const disruption = op.disruption ?? false

      out.moves.push({
        edgeId: op.move,
        points: op.points,
        t0: t,
        t1,
        to: op.to,
        label: op.label,
        detail: op.detail,
        disruption,
        pseudo: op.pseudo ?? false,
        loop: op.loop ?? false,
        tag,
      })
      out.arrivals.push({
        node: op.to,
        t: t1,
        disruption,
        final: options.finals.has(op.to),
        tag,
      })

      if (op.loop) out.loops.push({ node: op.to, t: t1, label: op.detail, tag })

      if (options.resting.has(op.to)) {
        close(active, op.to, t1, tag, out)
        active.set(op.to, t1)
      }

      t = t1
    } else if ("dwell" in op) {
      out.dwells.push({
        node: op.dwell,
        t0: t,
        t1: t + op.ms,
        kind: op.kind,
        ...(op.label === undefined ? {} : { label: op.label }),
        ...(op.caption === undefined ? {} : { caption: op.caption }),
        ...(op.detail === undefined ? {} : { detail: op.detail }),
        tag,
      })
      t += op.ms
    } else if ("group" in op) {
      const t0 = t

      t = run(op.ops, t, active, tag, out, options)
      out.groups.push({ id: op.group, t0, t1: t })
    } else if ("end" in op) {
      out.endings.push({ node: op.end, t, via: op.via, tag })
    } else if (op.join !== undefined) {
      const ends = op.fork.map((branch) =>
        run(branch, t, active, tag, out, options),
      )

      t = Math.max(t, ...ends)
    } else {
      const fade = options.branchFadeMs ?? defaultBranchFadeMs
      const ends = op.fork.map((branch) => {
        const own = new Map(active)
        const end = run(branch, t, own, tag, out, options)

        for (const [node, since] of own)
          out.stays.push({
            node,
            t0: since,
            t1: options.finals.has(node) ? Infinity : end + fade,
            tag,
          })

        return end
      })

      active.clear()
      t = Math.max(t, ...ends)
    }
  }

  return t
}

function emptyOutput(): Output {
  return {
    moves: [],
    arrivals: [],
    stays: [],
    dwells: [],
    loops: [],
    spans: [],
    endings: [],
    groups: [],
  }
}

/** Flattens ops into a timeline; every visual is then a pure function of the timeline and a time. */
export function buildTimeline(
  ops: readonly MotionOp[],
  options: TimelineOptions,
): Timeline {
  const out = emptyOutput()
  const active = new Map<string, number>()
  const endMs = run(ops, 0, active, 0, out, options)

  for (const [node, since] of active)
    out.stays.push({ node, t0: since, t1: Infinity, tag: 0 })

  return { ...out, endMs, totalMs: Math.round(endMs + options.tailMs) }
}

/** Plays each op list in turn (tags 0…n-1) with `gapMs` between them. */
export function buildSequentialTimeline(
  sequences: readonly (readonly MotionOp[])[],
  options: TimelineOptions & { readonly gapMs: number },
): Timeline {
  const out = emptyOutput()
  let t = 0
  let endMs = 0

  sequences.forEach((ops, tag) => {
    const active = new Map<string, number>()
    const end = run(ops, t, active, tag, out, options)
    const last = tag === sequences.length - 1
    const next = end + options.gapMs

    out.spans.push({ tag, t0: t, t1: end })

    for (const [node, since] of active)
      out.stays.push({ node, t0: since, t1: last ? Infinity : next, tag })
    endMs = end
    t = next
  })

  return { ...out, endMs, totalMs: Math.round(endMs + options.tailMs) }
}

/**
 * Distinct times a state in `resting` is reached, for ←/→ stepping and reduced-motion playback.
 * Arrivals at containers are skipped: the token continues into a leaf straight away.
 */
export function arrivalStops(
  timeline: Timeline,
  resting: ReadonlySet<string>,
): number[] {
  return [
    ...new Set(
      timeline.arrivals
        .filter((arrival) => resting.has(arrival.node))
        .map((arrival) => arrival.t),
    ),
  ].toSorted((left, right) => left - right)
}
