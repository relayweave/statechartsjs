export interface ClockState {
  readonly timeMs: number
  readonly playing: boolean
  readonly speed: number
}
export interface FrameScheduler {
  request(callback: (now: number) => void): void
}

export const playbackSpeeds = [0.5, 1, 2] as const

/** A backgrounded tab must not jump the timeline. */
const maxFrameStepMs = 64
/** Reduced motion jumps between arrivals at this pace. */
const reducedStepMs = 900

const animationFrames: FrameScheduler = {
  request: (callback) => {
    requestAnimationFrame(callback)
  },
}

/**
 * The single clock behind playback. Play, pause, scrub, speed and restart only change `timeMs`;
 * subscribers derive everything else from it.
 */
export class TimelineClock {
  #state: ClockState = { timeMs: 0, playing: false, speed: 1 }
  #totalMs = 0
  #stops: readonly number[] = []
  #reduced = false
  #listeners = new Set<() => void>()
  /** A frame callback is pending. */
  #scheduled = false
  #last: number | undefined
  #held = 0
  readonly #scheduler: FrameScheduler

  constructor(scheduler: FrameScheduler = animationFrames) {
    this.#scheduler = scheduler
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)

    return () => this.#listeners.delete(listener)
  }

  readonly getState = (): ClockState => this.#state

  /** Loads a new timeline: time 0, paused. `stops` are the arrival times. */
  load(totalMs: number, stops: readonly number[]): void {
    this.#totalMs = totalMs
    this.#stops = stops
    this.#update({ timeMs: 0, playing: false })
  }

  setReduced(reduced: boolean): void {
    this.#reduced = reduced
  }

  play(): void {
    if (this.#totalMs <= 0) return
    this.#update({
      playing: true,
      ...(this.#state.timeMs >= this.#totalMs ? { timeMs: 0 } : {}),
    })
  }

  pause(): void {
    this.#update({ playing: false })
  }

  toggle(): void {
    if (this.#state.playing) this.pause()
    else this.play()
  }

  restart(): void {
    this.#update({ timeMs: 0 })
    this.play()
  }

  seek(timeMs: number): void {
    this.#update({ timeMs: Math.min(this.#totalMs, Math.max(0, timeMs)) })
  }

  /** Pauses and moves to the previous or next arrival. */
  step(direction: -1 | 1): void {
    const time = this.#state.timeMs
    const target =
      direction > 0
        ? (this.#stops.find((stop) => stop > time + 0.5) ?? this.#totalMs)
        : (this.#stops.findLast((stop) => stop < time - 0.5) ?? 0)

    this.#update({ playing: false, timeMs: target })
  }

  cycleSpeed(): void {
    const index = playbackSpeeds.indexOf(
      this.#state.speed as (typeof playbackSpeeds)[number],
    )

    this.#update({
      speed: playbackSpeeds[(index + 1) % playbackSpeeds.length]!,
    })
  }

  #update(patch: Partial<ClockState>): void {
    const next = { ...this.#state, ...patch }

    if (
      next.timeMs === this.#state.timeMs &&
      next.playing === this.#state.playing &&
      next.speed === this.#state.speed
    )
      return

    if (next.playing && !this.#state.playing) {
      this.#last = undefined
      this.#held = 0
    }

    this.#state = next

    if (next.playing) this.#schedule()

    for (const listener of this.#listeners) listener()
  }

  #schedule(): void {
    if (this.#scheduled) return
    this.#scheduled = true
    this.#scheduler.request(this.#tick)
  }

  readonly #tick = (now: number): void => {
    this.#scheduled = false

    if (!this.#state.playing) return
    const elapsed =
      this.#last === undefined ? 0 : Math.min(maxFrameStepMs, now - this.#last)
    const { timeMs, speed } = this.#state

    this.#last = now
    let next = timeMs + elapsed * speed

    if (this.#reduced) {
      this.#held += elapsed * speed

      if (this.#held < reducedStepMs) {
        this.#schedule()

        return
      }

      this.#held = 0
      next = this.#stops.find((stop) => stop > timeMs) ?? this.#totalMs
    }

    if (next >= this.#totalMs)
      this.#update({ timeMs: this.#totalMs, playing: false })
    else {
      this.#update({ timeMs: next })
      this.#schedule()
    }
  }
}
