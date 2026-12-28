import {
  assign,
  event,
  fromPromise,
  payload,
  setup,
} from "@relayweave/statecharts"

export type Note = { id: string }

export const saveNote = fromPromise<Note, { title: string }>(
  async ({ input, signal }) => {
    const response = await fetch("/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
      signal,
    })

    if (!response.ok) throw new Error(`Save failed with ${response.status}`)

    return (await response.json()) as Note
  },
)

export const noteMachine = setup<{
  context: { title: string; noteId: string; error: string }
}>()({
  events: {
    EDIT: payload<{ title: string }>(),
    SAVE: event(),
    CANCEL: event(),
    RETRY: event(),
  },
  actors: { save: saveNote },
}).createMachine({
  id: "note",
  context: { title: "", noteId: "", error: "" },
  initial: "editing",
  states: {
    editing: {
      on: {
        EDIT: {
          actions: assign(({ event: edit }) => ({ title: edit.title })),
        },
        SAVE: {
          guard: ({ context }) => context.title.trim().length > 0,
          target: "saving",
        },
      },
    },
    saving: {
      invoke: {
        src: "save",
        input: ({ context }) => ({ title: context.title }),
        onDone: {
          target: "saved",
          actions: assign(({ event: done }) => ({
            noteId: done.output.id,
            error: "",
          })),
        },
        onError: {
          target: "failed",
          actions: assign(({ event: failure }) => ({
            error:
              failure.error instanceof Error
                ? failure.error.message
                : String(failure.error),
          })),
        },
      },
      on: { CANCEL: "editing" },
    },
    failed: {
      on: {
        RETRY: "saving",
        EDIT: {
          target: "editing",
          actions: assign(({ event: edit }) => ({ title: edit.title })),
        },
      },
    },
    saved: {
      on: {
        EDIT: {
          target: "editing",
          actions: assign(({ event: edit }) => ({
            title: edit.title,
            noteId: "",
          })),
        },
      },
    },
  },
})
