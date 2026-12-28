import { assign, fromPromise, setup } from "@relayweave/statecharts"
import { saveDelay } from "./save-delay.js"
import { isRecord } from "../app.js"

export type FormContext = {
  name: string
  email: string
  attempts: number
  message: string
  saved: boolean
}
export type SaveInput = {
  readonly name: string
  readonly email: string
  readonly attempt: number
}
export type SaveOutput = { readonly receipt: string }
export type FormEvent =
  | { type: "FIELD_CHANGED"; field: "name" | "email"; value: string }
  | { type: "SUBMIT" }
  | { type: "RETRY" }
  | { type: "EDIT" }
  | { type: "RESET" }
  | { type: "OPEN_NOTES" }
  | { type: "RETURN_TO_SUMMARY" }
  | { type: "RETURN_TO_REVIEW" }
export type FormInput = { readonly name?: string; readonly email?: string }
export const saveStorageKey = "relayweave.workbench.save.v1"

export function decodeFormContext(value: unknown): FormContext {
  if (
    !isRecord(value) ||
    typeof value.name !== "string" ||
    typeof value.email !== "string" ||
    typeof value.attempts !== "number" ||
    !Number.isSafeInteger(value.attempts) ||
    value.attempts < 0 ||
    typeof value.message !== "string" ||
    typeof value.saved !== "boolean"
  ) {
    throw new Error("Invalid form root context in checkpoint.")
  }

  return {
    name: value.name,
    email: value.email,
    attempts: value.attempts,
    message: value.message,
    saved: value.saved,
  }
}

/** Browser-local default service; scenarios and the sandbox replace it. */
export async function localSave(
  input: SaveInput,
  signal?: AbortSignal,
): Promise<SaveOutput> {
  await saveDelay(520, signal)

  if (signal?.aborted) throw new DOMException("Save cancelled", "AbortError")

  if (input.email.toLowerCase().includes("fail")) {
    throw new Error(
      "Local save rejected this address. Use Edit to remove “fail”, then submit again.",
    )
  }

  const raw = localStorage.getItem(saveStorageKey)
  let commits = 0

  if (raw !== null) {
    const previous: unknown = JSON.parse(raw)

    if (
      !isRecord(previous) ||
      previous.version !== 1 ||
      typeof previous.commits !== "number" ||
      !Number.isSafeInteger(previous.commits) ||
      previous.commits < 0 ||
      previous.commits >= Number.MAX_SAFE_INTEGER
    ) {
      throw new Error(
        "Invalid browser-local save record; clear relayweave.workbench.save.v1 to reset the demo data.",
      )
    }

    commits = previous.commits
  }

  const receipt = `rw-${String(commits + 1).padStart(3, "0")}`

  localStorage.setItem(
    saveStorageKey,
    JSON.stringify({ version: 1, commits: commits + 1, ...input, receipt }),
  )

  return { receipt }
}

/** Registered `saveDraft` source; scenarios replace it by identity. */
export const saveDraft = fromPromise<SaveOutput, SaveInput>(
  ({ input, signal }) => localSave(input, signal),
)

export const applicationMachine = setup<{
  context: FormContext
  events: FormEvent
  input: FormInput
}>()({
  actors: { saveDraft },
})
  .extend({
    guards: {
      completeForm: ({ context }) =>
        context.name.trim().length > 0 && context.email.includes("@"),
    },
    actions: {
      updateField: assign(({ context, event }) =>
        event.type === "FIELD_CHANGED"
          ? { ...context, [event.field]: event.value }
          : context,
      ),
      invalidForm: assign(({ context }) => ({
        ...context,
        saved: false,
        message: "Add a name and a valid email address before continuing.",
      })),
      startAttempt: assign(({ context }) => ({
        ...context,
        attempts: context.attempts + 1,
        message: "",
      })),
      expireReview: assign(({ context }) => ({
        ...context,
        message: "Review timer elapsed; no save was started.",
      })),
      recordFailure: assign(({ context, event }) =>
        event.type === "relayweave.error.actor.saveDraft"
          ? {
              ...context,
              saved: false,
              message:
                event.error instanceof Error
                  ? event.error.message
                  : "Save failed.",
            }
          : context,
      ),
      ignoredEvent: assign(({ event }) => ({
        message: `No active handler for ${event.type}; state unchanged.`,
      })),
      clearDraft: assign(() => ({
        name: "",
        email: "",
        attempts: 0,
        message: "",
        saved: false,
      })),
    },
  })
  .createMachine({
    id: "application",
    version: "1.0.0",
    initial: "editing",
    context: ({ input }) => ({
      name: input?.name ?? "Jordan Lee",
      email: input?.email ?? "jordan@example.com",
      attempts: 0,
      message: "",
      saved: false,
    }),
    states: {
      editing: {
        on: {
          FIELD_CHANGED: { actions: "updateField" },
          SUBMIT: [
            { guard: "completeForm", target: "review" },
            { actions: "invalidForm" },
          ],
        },
      },
      review: {
        initial: "summary",
        after: { "15000": { actions: "expireReview" } },
        on: {
          EDIT: "editing",
          SUBMIT: { target: "saving", actions: "startAttempt" },
        },
        states: {
          summary: { on: { OPEN_NOTES: "notes" } },
          notes: { on: { RETURN_TO_SUMMARY: "summary", SUBMIT: undefined } },
          remember: { type: "history", history: "shallow", target: "summary" },
        },
      },
      saving: {
        invoke: {
          id: "saveDraft",
          src: "saveDraft",
          input: ({ context }) => ({
            name: context.name,
            email: context.email,
            attempt: context.attempts,
          }),
          onDone: {
            target: "complete",
            actions: assign(({ context, event }) => ({
              ...context,
              saved: true,
              message: `Saved · ${event.output.receipt}`,
            })),
          },
          onError: { target: "error", actions: "recordFailure" },
        },
      },
      error: {
        on: {
          RETRY: { target: "saving", actions: "startAttempt" },
          EDIT: "editing",
        },
      },
      complete: {
        type: "final",
      },
    },
    on: {
      RESET: { target: ".editing", actions: "clearDraft" },
      RETURN_TO_REVIEW: ".review.remember",
      "*": { actions: "ignoredEvent" },
    },
  })
