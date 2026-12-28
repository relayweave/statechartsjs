//#region machine
import {
  assign,
  event,
  fromPromise,
  payload,
  setup,
} from "@relayweave/statecharts"

export function createEditorMachine(
  post: (title: string, signal: AbortSignal) => Promise<void>,
) {
  return setup<{ context: { title: string } }>()({
    events: {
      EDIT: payload<{ title: string }>(),
      SAVE: event(),
      RETRY: event(),
      CANCEL: event(),
    },
    actors: {
      save: fromPromise<void, { title: string }>(({ input, signal }) =>
        post(input.title, signal),
      ),
    },
  }).createMachine({
    id: "editor",
    context: { title: "" },
    initial: "editing",
    states: {
      editing: {
        on: {
          EDIT: {
            actions: assign(({ event: edit }) => ({ title: edit.title })),
          },
          SAVE: {
            guard: ({ context }) => context.title.trim() !== "",
            target: "saving",
          },
        },
      },
      saving: {
        invoke: {
          src: "save",
          input: ({ context }) => ({ title: context.title }),
          onDone: "saved",
          onError: "failed",
        },
        on: { CANCEL: "editing" },
      },
      failed: { on: { RETRY: "saving" } },
      saved: {},
    },
  })
}
//#endregion machine

//#region flags
export function createFlagsEditor(post: (title: string) => Promise<void>) {
  const state = { title: "", isSaving: false, hasError: false }

  async function save() {
    if (state.title.trim() === "") return

    state.isSaving = true

    try {
      await post(state.title)
      state.hasError = false
    } catch {
      state.hasError = true
    }

    state.isSaving = false
  }

  return { state, save }
}
//#endregion flags
