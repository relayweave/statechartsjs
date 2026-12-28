import type { Clock, Snapshot, Subscription } from "./types.js"
import { defaultClock } from "./clock.js"

/** Options for `waitFor`. */
export interface WaitForOptions {
  /** Milliseconds to wait before rejecting with `WaitForTimeoutError`; omitted means no limit. */
  readonly timeout?: number
  /** Aborting rejects with `signal.reason` and stops observing. */
  readonly signal?: AbortSignal
  /** Timer used for `timeout`; independent of the actor's own clock. Inject a fake clock in tests. */
  readonly clock?: Clock
}

/** Rejection of `waitFor` when its `timeout` elapses before the predicate matches. */
export class WaitForTimeoutError extends Error {
  /** The timeout in milliseconds that elapsed. */
  readonly timeout: number

  constructor(timeout: number) {
    super(`Timeout of ${timeout} ms exceeded`)
    this.name = "WaitForTimeoutError"
    this.timeout = timeout
  }
}

type WaitSnapshot = Pick<Snapshot, "status" | "error">
type ObservedActor<S> = {
  getSnapshot(): S
  subscribe(observer: {
    next(snapshot: NoInfer<S>): void
    error(error: unknown): void
    complete(): void
  }): Subscription
}

// A type guard narrows the resolved snapshot; any other predicate leaves it whole.
type Narrowed<S, Predicate> = Predicate extends ((
  snapshot: any,
) => snapshot is infer Guarded)
  ? Guarded extends S
    ? Guarded
    : S
  : S

/**
 * Resolves with the first snapshot of `actor` that satisfies `predicate`, checking the current
 * snapshot first. Observes only: it never starts or stops the actor.
 *
 * Rejects with the snapshot's `error` when the actor fails, with `WaitForTimeoutError` when
 * `options.timeout` elapses, with `signal.reason` when aborted, and with an `Error` when the
 * actor stops or finishes without the predicate ever matching. A predicate that throws rejects
 * with that error.
 *
 * When `predicate` is a type guard the promise resolves to the narrowed snapshot, so
 * `await waitFor(actor, (s) => s.status === "done")` exposes `s.output`.
 */
export function waitFor<
  S extends WaitSnapshot,
  Predicate extends (snapshot: S) => boolean,
>(
  actor: ObservedActor<S>,
  predicate: Predicate,
  options?: WaitForOptions,
): Promise<Narrowed<S, Predicate>> {
  return observe<S>(actor, predicate, options) as never
}

function observe<S extends WaitSnapshot>(
  actor: ObservedActor<S>,
  predicate: (snapshot: NoInfer<S>) => boolean,
  options?: WaitForOptions,
): Promise<S> {
  return new Promise<S>((resolve, reject) => {
    const signal = options?.signal

    if (signal?.aborted) {
      reject(signal.reason)

      return
    }

    const timeout = options?.timeout ?? Infinity

    if (timeout !== Infinity && (!Number.isFinite(timeout) || timeout < 0)) {
      reject(
        new RangeError(
          "waitFor.timeout: expected non-negative milliseconds or Infinity",
        ),
      )

      return
    }

    const clock = options?.clock ?? defaultClock
    let subscription: Subscription | undefined
    let timer: unknown
    let hasTimer = false
    let settled = false
    let seen: S | undefined

    const dispose = (): boolean => {
      if (settled) return false
      settled = true
      subscription?.unsubscribe()

      if (hasTimer) {
        hasTimer = false
        clock.clearTimeout(timer)
      }

      if (signal && onAbort) signal.removeEventListener("abort", onAbort)

      return true
    }

    const fail = (error: unknown): void => {
      if (dispose()) reject(error)
    }

    const onAbort = signal ? () => fail(signal.reason) : undefined
    const check = (snapshot: S): void => {
      // Actor subscriptions replay their current snapshot synchronously.
      if (settled || snapshot === seen) return
      seen = snapshot

      try {
        const matches = predicate(snapshot)

        if (settled) return

        if (matches) {
          if (dispose()) resolve(snapshot)
        } else if (snapshot.status === "error") {
          fail(snapshot.error)
        } else if (snapshot.status !== "active") {
          fail(new Error("Actor terminated without satisfying predicate"))
        }
      } catch (error) {
        fail(error)
      }
    }

    try {
      if (signal && onAbort)
        signal.addEventListener("abort", onAbort, { once: true })
      check(actor.getSnapshot())

      if (settled) return

      if (timeout !== Infinity) {
        timer = clock.setTimeout(() => {
          fail(new WaitForTimeoutError(timeout))
        }, timeout)
        hasTimer = true

        if (settled) {
          hasTimer = false
          clock.clearTimeout(timer)

          return
        }
      }

      subscription = actor.subscribe({
        next: check,
        error: fail,
        complete: () =>
          fail(new Error("Actor terminated without satisfying predicate")),
      })

      // A synchronous publication may settle before subscribe returns its disposer.
      if (settled) subscription.unsubscribe()
    } catch (error) {
      fail(error)
    }
  })
}
