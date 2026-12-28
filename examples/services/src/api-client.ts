import { parseReceipt, sameCommand } from "./api-contract.js"
import type { Receipt, SaveCommand } from "./api-contract.js"

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = "ApiError"
  }
}

const read = async (response: Response): Promise<unknown> => {
  const value: unknown = await response.json()

  if (!response.ok) {
    const message =
      typeof value === "object" &&
      value !== null &&
      "error" in value &&
      typeof value.error === "string"
        ? value.error
        : "API request failed"

    throw new ApiError(response.status, message)
  }

  return value
}

export function createApiClient(baseUrl: string) {
  return {
    async save(command: SaveCommand, signal?: AbortSignal): Promise<Receipt> {
      const response = await fetch(`${baseUrl}/drafts`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": command.operationId,
        },
        body: JSON.stringify(command),
        ...(signal ? { signal } : {}),
      })
      const receipt = parseReceipt(await read(response))

      if (!sameCommand(receipt, command))
        throw new Error("API returned a receipt for a different command")

      return receipt
    },
    async reconcile(operationId: string): Promise<Receipt | null> {
      const response = await fetch(
        `${baseUrl}/operations/${encodeURIComponent(operationId)}`,
      )

      if (response.status === 404) {
        await response.arrayBuffer()

        return null
      }

      const receipt = parseReceipt(await read(response))

      if (receipt.operationId !== operationId)
        throw new Error("API returned a different operation")

      return receipt
    },
  }
}
