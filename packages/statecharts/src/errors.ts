/**
 * Reported when an actor enters the `error` state and no subscriber has an `error` callback to
 * handle it, so a failed machine is never silent. The original failure is `cause`, and is also
 * `snapshot.error`.
 */
export class UnhandledActorError extends Error {
  /** The `id` of the machine whose actor failed. */
  readonly machineId: string
  /** Definition path of the failing action, service or transition when known. */
  readonly path?: string

  constructor(machineId: string, path: string | undefined, cause: unknown) {
    const detail = describe(cause)

    super(
      `Actor ${JSON.stringify(machineId)} entered the error state${path === undefined ? "" : ` at ${path}`}: ${detail}. ` +
        "Subscribe with an error callback to handle failures, or read snapshot.error.",
      { cause },
    )
    this.name = "UnhandledActorError"
    this.machineId = machineId

    if (path !== undefined) this.path = path
  }
}

// A thrown value may be anything, including an object (or an Error whose message is an
// object or symbol) that cannot become a string; building the report must never throw
// in place of the failure it describes.
function describe(cause: unknown): string {
  try {
    return String(cause instanceof Error ? cause.message : cause)
  } catch {
    return "a thrown value that cannot be converted to a string"
  }
}
