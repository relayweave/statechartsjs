export interface TimelineEntry {
  readonly id: number
  readonly title: string
  readonly event: string
  readonly state: string
  readonly active: readonly string[]
  readonly status: "active" | "done" | "stopped" | "error"
  readonly context: Readonly<Record<string, unknown>>
  readonly changed: readonly string[]
  readonly at: string
}

export function parseEventPayload(
  raw: string,
): { readonly value: unknown } | { readonly error: string } {
  try {
    return { value: JSON.parse(raw) as unknown }
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Enter valid JSON.",
    }
  }
}

export function contextChanges(
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
): readonly string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])

  return [...keys]
    .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .map(
      (key) =>
        `${key}: ${formatValue(before[key])} → ${formatValue(after[key])}`,
    )
}

export function appendBounded<T>(
  items: readonly T[],
  item: T,
  limit = 48,
): readonly T[] {
  return [...items, item].slice(-limit)
}

export function formatValue(value: unknown): string {
  if (value === undefined) return "—"

  try {
    return JSON.stringify(value) ?? "null"
  } catch {
    return String(value)
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export type ComposerEvent =
  | {
      readonly type: "FIELD_CHANGED"
      readonly field: "name" | "email"
      readonly value: string
    }
  | {
      readonly type:
        | "SUBMIT"
        | "RETRY"
        | "EDIT"
        | "RESET"
        | "RUN_CHECKS"
        | "OPEN_NOTES"
        | "RETURN_TO_SUMMARY"
        | "RETURN_TO_REVIEW"
    }

export function validateComposerEvent(
  example: "form" | "parallel",
  type: string,
  payload: unknown,
): { readonly event: ComposerEvent } | { readonly error: string } {
  if (!isRecord(payload))
    return { error: "Event payload must be a JSON object." }
  const keys = Object.keys(payload)

  if (example === "form" && type === "FIELD_CHANGED") {
    if (
      keys.length === 2 &&
      (payload.field === "name" || payload.field === "email") &&
      typeof payload.value === "string"
    ) {
      return { event: { type, field: payload.field, value: payload.value } }
    }

    return {
      error:
        'FIELD_CHANGED requires exactly {"field":"name"|"email","value":"string"}.',
    }
  }

  const emptyEvents =
    example === "form"
      ? [
          "SUBMIT",
          "EDIT",
          "RETRY",
          "RESET",
          "OPEN_NOTES",
          "RETURN_TO_SUMMARY",
          "RETURN_TO_REVIEW",
        ]
      : ["RUN_CHECKS", "RESET"]

  if (!emptyEvents.includes(type))
    return { error: `${type} is not supported by the ${example} example.` }

  if (keys.length !== 0)
    return { error: `${type} accepts an empty object payload.` }

  if (type === "SUBMIT") return { event: { type: "SUBMIT" } }

  if (type === "EDIT") return { event: { type: "EDIT" } }

  if (type === "RETRY") return { event: { type: "RETRY" } }

  if (type === "RUN_CHECKS") return { event: { type: "RUN_CHECKS" } }

  if (type === "OPEN_NOTES") return { event: { type: "OPEN_NOTES" } }

  if (type === "RETURN_TO_SUMMARY")
    return { event: { type: "RETURN_TO_SUMMARY" } }

  if (type === "RETURN_TO_REVIEW")
    return { event: { type: "RETURN_TO_REVIEW" } }

  return { event: { type: "RESET" } }
}
