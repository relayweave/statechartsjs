export type Draft = { readonly title: string; readonly email: string }
export type SaveCommand = Draft & { readonly operationId: string }
export type Receipt = SaveCommand & { readonly receipt: string }

export function validDraft(draft: Draft): boolean {
  return (
    draft.title.trim().length > 0 &&
    draft.title.length <= 200 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email) &&
    draft.email.length <= 254
  )
}

export function parseCommand(value: unknown): SaveCommand {
  if (
    typeof value !== "object" ||
    value === null ||
    !("operationId" in value) ||
    typeof value.operationId !== "string" ||
    !/^[a-zA-Z0-9-]{1,64}$/.test(value.operationId) ||
    !("title" in value) ||
    typeof value.title !== "string" ||
    !("email" in value) ||
    typeof value.email !== "string"
  )
    throw new TypeError(
      "command: expected operationId, title and email strings",
    )

  if (
    Object.keys(value).some(
      (key) => !["operationId", "title", "email"].includes(key),
    )
  )
    throw new TypeError("command: unknown field")
  const command = {
    operationId: value.operationId,
    title: value.title,
    email: value.email,
  }

  if (!validDraft(command))
    throw new TypeError("command: a title and valid email are required")

  return command
}

export function parseReceipt(value: unknown): Receipt {
  if (
    typeof value !== "object" ||
    value === null ||
    !("receipt" in value) ||
    typeof value.receipt !== "string" ||
    value.receipt.length === 0 ||
    !("operationId" in value) ||
    !("title" in value) ||
    !("email" in value)
  )
    throw new TypeError(
      "receipt: expected command fields and a nonempty receipt string",
    )

  if (
    Object.keys(value).some(
      (key) => !["operationId", "title", "email", "receipt"].includes(key),
    )
  )
    throw new TypeError("receipt: unknown field")
  const command = parseCommand({
    operationId: value.operationId,
    title: value.title,
    email: value.email,
  })

  return { ...command, receipt: value.receipt }
}

export function sameCommand(left: SaveCommand, right: SaveCommand): boolean {
  return (
    left.operationId === right.operationId &&
    left.title === right.title &&
    left.email === right.email
  )
}
