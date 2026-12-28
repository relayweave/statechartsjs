import type { FrameScheduler } from "../../src/motion/clock.js"

/** A frame scheduler the test steps explicitly. Time only moves when the test says so. */
export class ManualFrames implements FrameScheduler {
  #queue: Array<(now: number) => void> = []
  #now = 0

  request(callback: (now: number) => void): void {
    this.#queue.push(callback)
  }

  get pending(): number {
    return this.#queue.length
  }

  /** Runs the callbacks queued so far as one frame, `stepMs` after the previous one. */
  step(stepMs: number): void {
    const batch = this.#queue

    this.#now += stepMs
    this.#queue = []

    for (const callback of batch) callback(this.#now)
  }

  /** Steps until no frame is requested. Throws past `maxFrames` so a runaway clock fails fast. */
  runUntilIdle(stepMs: number, maxFrames: number): number {
    let frames = 0

    while (this.#queue.length > 0) {
      if (frames >= maxFrames)
        throw new Error(`Frames still pending after ${maxFrames} steps`)
      this.step(stepMs)
      frames += 1
    }

    return frames
  }
}
