import type { InspectionEvent } from "@relayweave/statecharts"
import { useSyncExternalStore } from "react"

export const defaultRecorderLimit = 200

export interface InspectionRecorderOptions {
  /** Most records retained; the oldest are dropped first. Default: 200. */
  readonly limit?: number
  /**
   * Called with every record before it is stored. Return the record to keep (for
   * example without its event payload) or `null` to drop it. The argument is the
   * runtime's own object: build a new one rather than mutating it.
   */
  readonly redact?: (record: InspectionEvent) => InspectionEvent | null
}

/** What a recorder holds at one moment. A new object is published on every change. */
export interface InspectionLog {
  /** Oldest first, at most `limit` entries. */
  readonly records: readonly InspectionEvent[]
  /** Records stored and later pushed out by the bound since the last `clear()`. */
  readonly dropped: number
}

export interface InspectionRecorder {
  readonly limit: number
  /** Pass as `createActor(machine, { inspect: recorder.inspect })`. */
  readonly inspect: (record: InspectionEvent) => void
  getLog(): InspectionLog
  subscribe(listener: () => void): () => void
  clear(): void
}

/**
 * A bounded, subscribable store for one or more actors' inspection records.
 *
 * It keeps only the structural part of each record's snapshot (`value`, `status`,
 * `active`), so retained records never hold on to context data.
 */
export function createInspectionRecorder(
  options: InspectionRecorderOptions = {},
): InspectionRecorder {
  const { limit = defaultRecorderLimit, redact } = options

  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError(
      `Inspection recorder limit must be a positive integer, received ${String(limit)}.`,
    )

  const listeners = new Set<() => void>()
  let records: InspectionEvent[] = []
  let dropped = 0
  let log: InspectionLog = { records: [], dropped: 0 }
  const publish = (): void => {
    log = { records: records.slice(), dropped }

    for (const listener of listeners) listener()
  }

  return {
    limit,
    inspect(record) {
      const kept = redact ? redact(record) : record

      if (kept === null) return
      const { snapshot } = kept

      records.push(
        snapshot
          ? {
              ...kept,
              snapshot: {
                value: snapshot.value,
                status: snapshot.status,
                active: snapshot.active,
              },
            }
          : kept,
      )

      if (records.length > limit) {
        records.shift()
        dropped += 1
      }

      publish()
    },
    getLog: () => log,
    subscribe(listener) {
      listeners.add(listener)

      return () => {
        listeners.delete(listener)
      }
    },
    clear() {
      if (records.length === 0 && dropped === 0) return
      records = []
      dropped = 0
      publish()
    },
  }
}

/** The recorder's current log, re-rendering whenever it changes. */
export function useInspectionLog(recorder: InspectionRecorder): InspectionLog {
  return useSyncExternalStore(
    recorder.subscribe,
    recorder.getLog,
    recorder.getLog,
  )
}
