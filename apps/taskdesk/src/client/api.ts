import {
  operationSchema,
  receiptSchema,
  workspaceSchema,
} from "../shared/contracts.js"
import type { Command, Operation, Receipt } from "../shared/contracts.js"
import type { TaskApi } from "../app.js"

export class TaskApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = "TaskApiError"
  }
}

async function readResponse(response: Response): Promise<unknown> {
  const value: unknown = await response.json()

  if (!response.ok) {
    const message =
      typeof value === "object" &&
      value !== null &&
      "error" in value &&
      typeof value.error === "string"
        ? value.error
        : "The server could not complete this change."

    throw new TaskApiError(response.status, message)
  }

  return value
}

export function makeOperation(command: Command): Operation {
  return operationSchema.parse({ operationId: crypto.randomUUID(), command })
}

export function createTaskApi(base = ""): TaskApi {
  return {
    async load(signal) {
      return workspaceSchema.parse(
        await readResponse(
          await fetch(`${base}/api/workspace`, { signal, cache: "no-store" }),
        ),
      )
    },
    async commit(operation, signal): Promise<Receipt> {
      // A resumed request first reads its durable receipt; never trust a lost acknowledgement.
      const existing = await fetch(
        `${base}/api/operations/${encodeURIComponent(operation.operationId)}`,
        { signal, cache: "no-store" },
      )
      let receipt: Receipt

      if (existing.status === 404) {
        await existing.arrayBuffer()
        receipt = receiptSchema.parse(
          await readResponse(
            await fetch(`${base}/api/commands`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "Idempotency-Key": operation.operationId,
              },
              body: JSON.stringify(operation),
              signal,
            }),
          ),
        )
      } else receipt = receiptSchema.parse(await readResponse(existing))

      if (receipt.operationId !== operation.operationId)
        throw new Error("The API returned a different operation's receipt.")

      if (JSON.stringify(receipt.command) !== JSON.stringify(operation.command))
        throw new TaskApiError(
          409,
          "This operation ID belongs to a different change. Refresh to reconcile.",
        )

      return receipt
    },
  }
}
