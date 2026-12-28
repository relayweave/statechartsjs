import type { Actor } from "@relayweave/statecharts"
import type { AppContext, AppEvent } from "../app.js"
import type { View } from "../shared/contracts.js"

export const checkpointKey = "taskdesk.execution.v1"

interface RecoveryTab {
  readonly sessionStorage: Pick<Storage, "getItem" | "setItem" | "removeItem">
}

export function readTaskCheckpoint(tab: RecoveryTab): unknown {
  const raw = tab.sessionStorage.getItem(checkpointKey)

  return raw === null ? undefined : JSON.parse(raw)
}

export function persistTaskCheckpoint(
  actor: Actor<AppContext, AppEvent, { view: View }>,
  tab: RecoveryTab,
): void {
  const snapshot = actor.getSnapshot()

  // Unmount/stop must not replace the last resumable checkpoint with a terminal actor.
  if (snapshot.status !== "active") return

  if (snapshot.context.pending)
    tab.sessionStorage.setItem(
      checkpointKey,
      JSON.stringify(actor.getPersistedSnapshot()),
    )
  else tab.sessionStorage.removeItem(checkpointKey)
}
