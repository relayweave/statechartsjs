import type { EventObject } from "./types.js"

/** Canonical object predicate for this dependency-free package's parsers. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function isEvent(value: unknown): value is EventObject {
  return (
    isRecord(value) && typeof value.type === "string" && value.type.length > 0
  )
}

/** Asynchronous work must have an invocation scope, not an unowned action/guard continuation. */
export function assertSynchronous(value: unknown, path: string): void {
  if (
    value === null ||
    (typeof value !== "object" && typeof value !== "function") ||
    !("then" in value) ||
    typeof value.then !== "function"
  )
    return
  void Promise.resolve(value).catch((error: unknown) => {
    queueMicrotask(() => {
      throw error
    })
  })

  throw new TypeError(
    `${path}: expected synchronous execution; put asynchronous work in an invoked fromPromise/fromCallback service`,
  )
}
