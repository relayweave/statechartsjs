import {
  assign,
  createActor,
  event,
  parseGraph,
  payload,
  setup,
  type GraphModel,
  type InspectionEvent,
} from "@relayweave/statecharts"

//#region machine
export const reviewMachine = setup<{ context: { approved: boolean } }>()({
  events: { APPROVE: payload<{ comment: string }>(), PUBLISH: event() },
}).createMachine({
  id: "review",
  context: { approved: false },
  initial: "editing",
  states: {
    editing: {
      on: {
        APPROVE: { actions: assign({ approved: true }) },
        PUBLISH: [
          { guard: ({ context }) => context.approved, target: "published" },
          { target: "blocked" },
        ],
      },
    },
    published: { type: "final" },
    blocked: {},
  },
})
//#endregion machine

//#region graph
export function exportGraph(): string {
  // Structure only: names, relationships and ordering. No closures.
  return JSON.stringify(reviewMachine.getGraph())
}

export function importGraph(text: string): GraphModel {
  // Untrusted input: throws with a path-bearing message if it is malformed.
  return parseGraph(JSON.parse(text) as unknown)
}
//#endregion graph

//#region recorder
export function createRecorder(limit: number) {
  const records: Omit<InspectionEvent, "event" | "snapshot">[] = []

  return {
    records,
    inspect(record: InspectionEvent): void {
      // Keep identifiers and outcomes. Drop payloads and snapshots.
      const { event: _event, snapshot: _snapshot, ...kept } = record

      records.push(kept)

      // A bounded buffer: the application decides how much history to keep.
      if (records.length > limit) records.shift()
    },
  }
}

export function publishWithoutApproval(limit = 100) {
  const recorder = createRecorder(limit)
  const actor = createActor(reviewMachine, {
    inspect: recorder.inspect,
  }).start()

  actor.send({ type: "PUBLISH" })
  actor.stop()

  return recorder.records
}
//#endregion recorder
