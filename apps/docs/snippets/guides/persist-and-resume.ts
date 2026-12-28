//#region machine
import {
  assign,
  fromPromise,
  payload,
  setup,
  restoreActor,
} from "@relayweave/statecharts"
import type { Actor, Clock, EventFrom } from "@relayweave/statecharts"

export type DraftContext = { title: string; operationId: string }

export const saveDraft = fromPromise<string, string>(async ({ input }) => input)

export const draftMachine = setup<{ context: DraftContext }>()({
  events: {
    EDIT: payload<{ title: string }>(),
    SAVE: payload<{ operationId: string }>(),
  },
  actors: { saveDraft },
}).createMachine({
  id: "draft",
  // Bump this whenever guards, actions or services change behavior.
  version: "1",
  context: { title: "", operationId: "" },
  initial: "editing",
  states: {
    editing: {
      after: { 10_000: "expired" },
      on: {
        EDIT: { actions: assign(({ event: edit }) => ({ title: edit.title })) },
        SAVE: {
          target: "saving",
          actions: assign(({ event: save }) => ({
            operationId: save.operationId,
          })),
        },
      },
    },
    saving: {
      invoke: {
        id: "save",
        src: "saveDraft",
        input: ({ context }) => context.operationId,
        onDone: "saved",
      },
    },
    saved: { type: "final" },
    expired: { type: "final" },
  },
})

export type DraftActor = Actor<DraftContext, EventFrom<typeof draftMachine>>
//#endregion machine

//#region decoders
export function decodeDraftContext(value: unknown): DraftContext {
  if (
    typeof value !== "object" ||
    value === null ||
    !("title" in value) ||
    typeof value.title !== "string" ||
    !("operationId" in value) ||
    typeof value.operationId !== "string"
  ) {
    throw new TypeError("Invalid draft context")
  }

  return { title: value.title, operationId: value.operationId }
}
//#endregion decoders

//#region store
import { persistCheckpoints } from "@relayweave/statecharts"

const key = "draft-checkpoint"

export function keepDraftCheckpoint(
  actor: DraftActor,
  storage: Pick<Storage, "setItem" | "removeItem">,
  onError: (error: unknown) => void,
) {
  return persistCheckpoints(actor, {
    save: (checkpoint) => storage.setItem(key, JSON.stringify(checkpoint)),
    // Done or failed: nothing left to resume. Stopping keeps the checkpoint.
    clear: () => storage.removeItem(key),
    onError, // quota, serialization and checkpoint failures
  })
}
//#endregion store

//#region resume
export type Resume =
  | { kind: "fresh" }
  | {
      kind: "restored"
      actor: DraftActor
    }

export function resumeDraft(
  storage: Pick<Storage, "getItem">,
  clock?: Clock,
): Resume {
  const saved = storage.getItem(key)

  if (saved === null) return { kind: "fresh" }

  const actor = restoreActor(draftMachine, {
    snapshot: JSON.parse(saved) as unknown,
    restore: {
      context: decodeDraftContext,
      restartInvocations(invocation, context) {
        // The application has already reconciled this operation id with its server.
        return (
          invocation.src === "saveDraft" &&
          invocation.input === context.operationId &&
          context.operationId !== ""
        )
      },
    },
    ...(clock ? { clock } : {}),
  })

  return { kind: "restored", actor: actor.start() }
}
//#endregion resume
