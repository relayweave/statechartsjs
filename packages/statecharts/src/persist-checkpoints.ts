import type {
  Actor,
  EventObject,
  PersistedSnapshot,
  Subscription,
} from "./types.js"
import { actorInternals } from "./actor.js"

export interface PersistCheckpointsOptions {
  /** Stores the latest checkpoint. Async saves never overlap; newer states coalesce behind them. */
  readonly save: (checkpoint: PersistedSnapshot) => void | PromiseLike<void>
  /** Removes the stored checkpoint once the actor is done or has failed. Not called on `stop()`. */
  readonly clear?: () => void | PromiseLike<void>
  /** Receives checkpoint, `save` and `clear` failures. Omitted: rethrown asynchronously to the host. */
  readonly onError?: (error: unknown) => void
}

type Intent = "save" | "clear"

const isThenable = (value: unknown): value is PromiseLike<void> =>
  typeof value === "object" &&
  value !== null &&
  "then" in value &&
  typeof value.then === "function"

/**
 * Writes checkpoints of an actor as it runs, only when the actor is quiescent: after the
 * macrostep that produced a state and after every subscriber has had its turn, so subscribers
 * that send events never make a write fail. Publications that happen while a macrostep is still
 * running coalesce into one write of the latest state. `stop()` keeps the last written
 * checkpoint; done and error clear it. Returns a subscription that ends persistence.
 *
 * Throws synchronously when the machine has no `version`: checkpoints are tied to an explicit
 * machine version, so set `version` on the machine definition before persisting.
 */
export function persistCheckpoints<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
>(
  actor: Actor<C, E, I, O, Em>,
  options: PersistCheckpointsOptions,
): Subscription {
  const { save, clear } = options
  const { whenQuiescent, version } = actorInternals(actor)

  if (version === undefined)
    throw new TypeError(
      'persistCheckpoints: the machine has no version. Checkpoints are tied to an explicit machine version; add `version: "1"` to the machine definition and change it whenever the definition or its implementations change incompatibly',
    )

  const report = (error: unknown): void => {
    if (options.onError) {
      try {
        options.onError(error)

        return
      } catch (thrown) {
        error = thrown
      }
    }

    queueMicrotask(() => {
      throw error
    })
  }

  let live = true
  let pending: Intent | undefined
  let inFlight = false
  let scheduled = false

  const settle = (): void => {
    inFlight = false
    flush()
  }

  const perform = (operation: () => void | PromiseLike<void>): void => {
    let result: void | PromiseLike<void>

    try {
      result = operation()
    } catch (error) {
      report(error)

      return
    }

    if (!isThenable(result)) return
    inFlight = true
    result.then(settle, (error: unknown) => {
      report(error)
      settle()
    })
  }

  const flush = (): void => {
    const intent = pending

    if (!live || inFlight || !intent) return
    pending = undefined

    if (intent === "clear") {
      if (clear) perform(clear)

      return
    }

    if (actor.getSnapshot().status !== "active") return
    let checkpoint: PersistedSnapshot

    try {
      checkpoint = actor.getPersistedSnapshot()
    } catch (error) {
      report(error)

      return
    }

    perform(() => save(checkpoint))
  }

  const request = (intent: Intent): void => {
    // A clear is final: later or coalesced saves never resurrect a finished run.
    if (pending !== "clear") pending = intent

    if (scheduled) return
    scheduled = true
    whenQuiescent(() => {
      scheduled = false
      flush()
    })
  }

  // Failure is observed through the published error snapshot, not an error callback:
  // an error callback would count as handling the failure and silence its report.
  const subscription = actor.subscribe({
    next: (snapshot) => {
      if (snapshot.status === "active") request("save")
      else if (snapshot.status === "error") request("clear")
    },
    complete: () => {
      if (actor.getSnapshot().status === "done") request("clear")
      else if (pending === "save") pending = undefined
    },
  })

  return {
    unsubscribe: () => {
      live = false
      pending = undefined
      subscription.unsubscribe()
    },
  }
}
