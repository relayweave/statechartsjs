//#region hydrated
import { useSyncExternalStore } from "react"

const subscribeNever = () => () => {}

/** False while the server renders and during hydration, true on the client afterwards. */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  )
}
//#endregion hydrated

//#region editor
import { persistCheckpoints } from "@relayweave/statecharts"
import type { RestoreOptions } from "@relayweave/statecharts"
import { useActorRef, useSelector } from "@relayweave/statecharts-react"
import { useEffect } from "react"
import { decodeDraftContext, draftMachine } from "./persist-and-resume"
import type { DraftContext } from "./persist-and-resume"

export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">

export const draftKey = "draft-checkpoint"

const restore: RestoreOptions<DraftContext> = {
  context: decodeDraftContext,
  // The save was reconciled with the server before this checkpoint was trusted.
  restartInvocations: (invocation, context) =>
    invocation.src === "saveDraft" && invocation.input === context.operationId,
}

export function DraftEditor({ storage }: { storage: DraftStorage }) {
  // The function runs once, when the component creates its actor: the storage
  // read and JSON.parse do not repeat on every render. A bad checkpoint throws
  // here, during render, into the nearest error boundary.
  const actor = useActorRef(draftMachine, () => {
    const saved = storage.getItem(draftKey)

    return saved === null
      ? {}
      : { snapshot: JSON.parse(saved) as unknown, restore }
  })
  const title = useSelector(actor, (snapshot) => snapshot.context.title)

  useEffect(() => {
    const subscription = persistCheckpoints(actor, {
      save: (checkpoint) =>
        storage.setItem(draftKey, JSON.stringify(checkpoint)),
      clear: () => storage.removeItem(draftKey),
      onError: (error) => console.error("Could not keep the draft", error),
    })

    return () => subscription.unsubscribe()
  }, [actor, storage])

  return (
    <input
      value={title}
      onChange={(change) =>
        actor.send({ type: "EDIT", title: change.target.value })
      }
    />
  )
}
//#endregion editor

//#region screen
import { Component, useState } from "react"
import type { ReactNode } from "react"

class DraftBoundary extends Component<
  { children: ReactNode; onDiscard: () => void },
  { failed: boolean }
> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override render() {
    return this.state.failed ? (
      <button onClick={this.props.onDiscard}>
        The saved draft could not be restored. Discard it
      </button>
    ) : (
      this.props.children
    )
  }
}

export function DraftScreen({ storage }: { storage: DraftStorage }) {
  const hydrated = useHydrated()
  const [attempt, setAttempt] = useState(0)

  // The server cannot read the browser's storage, so render the restored draft
  // only once hydration is done; the first client render then matches the server.
  if (!hydrated) return <p>Loading the draft…</p>

  return (
    <DraftBoundary
      // A new key mounts a new editor, and with it a new actor.
      key={attempt}
      onDiscard={() => {
        storage.removeItem(draftKey)
        setAttempt((value) => value + 1)
      }}
    >
      <DraftEditor storage={storage} />
    </DraftBoundary>
  )
}
//#endregion screen
