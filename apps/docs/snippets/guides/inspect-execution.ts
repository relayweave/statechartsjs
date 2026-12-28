//#region machine
import {
  assign,
  createActor,
  event,
  payload,
  setup,
} from "@relayweave/statecharts"
import type { InspectionEvent } from "@relayweave/statecharts"

export const accountMachine = setup<{ context: { email: string } }>()({
  events: {
    EDIT: payload<{ email: string }>(),
    SUBMIT: event(),
  },
}).createMachine({
  id: "account",
  context: { email: "" },
  initial: "editing",
  states: {
    editing: {
      on: {
        EDIT: {
          actions: assign(({ event: edit }) => ({ email: edit.email })),
        },
        SUBMIT: {
          guard: ({ context }) => context.email.includes("@"),
          target: "submitted",
        },
      },
    },
    submitted: { type: "final" },
  },
})
//#endregion machine

//#region sink
export type StoredRecord = {
  sequence: number
  type: string
  event?: { type: string }
  nodeId?: string
  result?: boolean
}

/** Keeps the newest `limit` records and never stores event payloads. */
export function createRecorder(limit: number) {
  const records: StoredRecord[] = []

  return {
    records,
    sink(record: InspectionEvent): void {
      records.push({
        sequence: record.sequence,
        type: record.type,
        ...(record.event ? { event: { type: record.event.type } } : {}),
        ...(record.nodeId ? { nodeId: record.nodeId } : {}),
        ...(record.result === undefined ? {} : { result: record.result }),
      })

      if (records.length > limit) records.splice(0, records.length - limit)
    },
  }
}
//#endregion sink

//#region run
export function runWithInspection(limit: number) {
  const recorder = createRecorder(limit)
  const actor = createActor(accountMachine, { inspect: recorder.sink })

  actor.start()
  actor.send({ type: "SUBMIT" }) // rejected: no email yet
  actor.send({ type: "EDIT", email: "ada@example.com" })
  actor.send({ type: "SUBMIT" })
  actor.stop()

  return recorder.records
}
//#endregion run
