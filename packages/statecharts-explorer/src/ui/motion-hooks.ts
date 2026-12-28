import { useEffect, useState, useSyncExternalStore } from "react"
import type { ClockState, TimelineClock } from "../motion/clock.js"

/**
 * Subscribes to one derived value of the clock. Only components that read `timeMs` re-render every
 * frame; a selector that returns a coarser value re-renders only when that value changes.
 */
export function useClockState<T>(
  clock: TimelineClock,
  select: (state: ClockState) => T,
): T {
  const snapshot = () => select(clock.getState())

  return useSyncExternalStore(clock.subscribe, snapshot, snapshot)
}

const reducedMotionQuery = "(prefers-reduced-motion: reduce)"

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () =>
      typeof window.matchMedia === "function" &&
      window.matchMedia(reducedMotionQuery).matches,
  )

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return
    const query = window.matchMedia(reducedMotionQuery)
    const change = () => setReduced(query.matches)

    query.addEventListener("change", change)

    return () => query.removeEventListener("change", change)
  }, [])

  return reduced
}
