import type { Clock } from "./types.js"

const nativeMaximum = 2_147_483_647

/** Only oversized timers allocate a cancellable countdown; ordinary handles stay native. */
function longTimeout(callback: () => void, delay: number): () => void {
  let remaining = delay
  let observedAt = performance.now()
  let cancelled = false
  let handle: ReturnType<typeof setTimeout>
  const tick = (): void => {
    if (cancelled) return
    const now = performance.now()

    remaining = Math.max(0, remaining - (now - observedAt))
    observedAt = now

    if (remaining > 0) {
      handle = globalThis.setTimeout(tick, Math.min(remaining, nativeMaximum))
    } else {
      cancelled = true
      callback()
    }
  }

  handle = globalThis.setTimeout(tick, nativeMaximum)

  return () => {
    if (cancelled) return
    cancelled = true
    globalThis.clearTimeout(handle)
  }
}

export const defaultClock: Clock = {
  now: () => performance.now(),
  setTimeout: (callback, delay) =>
    delay > nativeMaximum
      ? longTimeout(callback, delay)
      : globalThis.setTimeout(callback, delay),
  clearTimeout: (handle) => {
    if (typeof handle === "function") handle()
    else globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>)
  },
}
