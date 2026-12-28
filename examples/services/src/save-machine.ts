import { assign, event, payload, setup } from "@relayweave/statecharts"
import type { ActorLogic, EventFrom } from "@relayweave/statecharts"
import { parseCommand, parseReceipt, validDraft } from "./api-contract.js"
import type { Draft, Receipt, SaveCommand } from "./api-contract.js"

export type SaveContext = {
  title: string
  email: string
  command: SaveCommand | null
  receipt: Receipt | null
  attempts: number
  error: string
}
export type SaveEvent = EventFrom<ReturnType<typeof createSaveMachine>>

export function decodeSaveContext(value: unknown): SaveContext {
  if (
    typeof value !== "object" ||
    value === null ||
    !("title" in value) ||
    typeof value.title !== "string" ||
    !("email" in value) ||
    typeof value.email !== "string" ||
    !("command" in value) ||
    !("receipt" in value) ||
    !("attempts" in value) ||
    typeof value.attempts !== "number" ||
    !Number.isSafeInteger(value.attempts) ||
    value.attempts < 0 ||
    !("error" in value) ||
    typeof value.error !== "string"
  )
    throw new TypeError("context: invalid save form")
  const command = value.command === null ? null : parseCommand(value.command)
  const receipt = value.receipt === null ? null : parseReceipt(value.receipt)

  if (
    command &&
    (command.title !== value.title || command.email !== value.email)
  )
    throw new TypeError("context.command: draft differs from captured command")

  if (
    receipt &&
    (!command ||
      receipt.operationId !== command.operationId ||
      receipt.title !== command.title ||
      receipt.email !== command.email)
  )
    throw new TypeError("context.receipt: belongs to a different command")

  return {
    title: value.title,
    email: value.email,
    command,
    receipt,
    attempts: value.attempts,
    error: value.error,
  }
}

/** Implementation injection changes neither the state graph nor event contract. */
export function createSaveMachine(save: ActorLogic<Receipt, SaveCommand>) {
  return setup<{
    context: SaveContext
    output: Receipt | null
  }>()({
    events: {
      EDIT: payload<Draft>(),
      REVIEW: event(),
      SAVE: payload<Pick<SaveCommand, "operationId">>(),
      RETRY: event(),
      NAVIGATE: event(),
    },
    actors: { save },
  }).createMachine({
    id: "http-draft-save",
    version: "1.0.0",
    context: {
      title: "",
      email: "",
      command: null,
      receipt: null,
      attempts: 0,
      error: "",
    },
    initial: "editing",
    output: ({ context }) => context.receipt,
    on: { NAVIGATE: ".away" },
    states: {
      editing: {
        on: {
          EDIT: {
            actions: assign(({ event: message }) => ({
              title: message.title,
              email: message.email,
              command: null,
              receipt: null,
              error: "",
            })),
          },
          REVIEW: [
            { guard: ({ context }) => validDraft(context), target: "review" },
            {
              actions: assign(() => ({
                error: "A title and valid email are required",
              })),
            },
          ],
        },
      },
      review: {
        on: {
          EDIT: {
            target: "editing",
            actions: assign(({ event: message }) => ({
              title: message.title,
              email: message.email,
              command: null,
              receipt: null,
              error: "",
            })),
          },
          SAVE: {
            target: "saving",
            actions: assign(({ context, event: message }) => ({
              command: parseCommand({
                operationId: message.operationId,
                title: context.title,
                email: context.email,
              }),
              attempts: context.attempts + 1,
              error: "",
            })),
          },
        },
      },
      saving: {
        invoke: {
          id: "save",
          src: "save",
          input: ({ context }) => {
            if (!context.command)
              throw new Error("saving requires an immutable command")

            return context.command
          },
          onDone: {
            target: "saved",
            actions: assign(({ event: message }) => ({
              receipt: message.output,
            })),
          },
          onError: {
            target: "error",
            actions: assign(({ event: message }) => ({
              error:
                message.error instanceof Error
                  ? message.error.message
                  : String(message.error),
            })),
          },
        },
      },
      error: {
        on: {
          RETRY: {
            target: "saving",
            actions: assign(({ context }) => ({
              attempts: context.attempts + 1,
              error: "",
            })),
          },
          EDIT: {
            target: "away",
            actions: assign(({ event: message }) => ({
              title: message.title,
              email: message.email,
              command: null,
              receipt: null,
              error: "",
            })),
          },
        },
      },
      saved: { type: "final" },
      away: { type: "final" },
    },
  })
}
