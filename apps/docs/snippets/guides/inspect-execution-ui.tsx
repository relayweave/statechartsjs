//#region recorder
import type { InspectionRecorder } from "@relayweave/statecharts-explorer/ui"
import { createInspectionRecorder } from "@relayweave/statecharts-explorer/ui"

/** One bounded recorder per actor. Records keep event types, never payloads. */
export function createAccountRecorder(): InspectionRecorder {
  return createInspectionRecorder({
    limit: 100,
    redact: (record) =>
      record.event ? { ...record, event: { type: record.event.type } } : record,
  })
}
//#endregion recorder

//#region embed
import { useActorRef } from "@relayweave/statecharts-react"
import { ActorInspector } from "@relayweave/statecharts-explorer/ui"
import "@relayweave/statecharts-explorer/ui/live.css"
import { accountMachine } from "./inspect-execution"

const graph = accountMachine.getGraph()

export function AccountInspector({
  recorder,
}: {
  recorder: InspectionRecorder
}) {
  // The hook owns the actor: it starts it after mount and stops it on unmount.
  const actor = useActorRef(accountMachine, { inspect: recorder.inspect })

  return (
    <ActorInspector
      actor={actor}
      graph={graph}
      recorder={recorder}
      events={[{ type: "EDIT", email: "ada@example.com" }, { type: "SUBMIT" }]}
    />
  )
}
//#endregion embed

//#region read-only
export function ReadOnlyAccountInspector({
  recorder,
}: {
  recorder: InspectionRecorder
}) {
  const actor = useActorRef(accountMachine, { inspect: recorder.inspect })

  // No `events` prop: the inspector can watch the actor but never send to it.
  return <ActorInspector actor={actor} graph={graph} recorder={recorder} />
}
//#endregion read-only
