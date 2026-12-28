import { createServer } from "node:http"
import type { IncomingMessage, ServerResponse } from "node:http"
import { parseCommand, sameCommand } from "./api-contract.js"
import type { Receipt } from "./api-contract.js"

const reply = (
  response: ServerResponse,
  status: number,
  value: unknown,
): void => {
  if (response.destroyed) return
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(value))
}

const body = async (request: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = []
  let bytes = 0

  for await (const chunk of request) {
    if (!Buffer.isBuffer(chunk))
      throw new TypeError("body: expected UTF-8 JSON")
    bytes += chunk.byteLength

    if (bytes > 4096) throw new TypeError("body: exceeds 4096 bytes")
    chunks.push(chunk)
  }

  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"))

  return value
}

/** Ephemeral local pilot backend, not a durable or authenticated production server. */
export async function startPilotApi(
  options: {
    readonly failFirstRequest?: boolean
    readonly holdFirstAcknowledgement?: boolean
  } = {},
) {
  const records = new Map<string, Receipt>()
  const committed = Promise.withResolvers<Receipt>()
  const acknowledgement = Promise.withResolvers<void>()
  let failNext = options.failFirstRequest ?? false
  let requests = 0
  let held = false

  const handle = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1")

    if (request.method === "GET" && url.pathname.startsWith("/operations/")) {
      const saved = records.get(
        decodeURIComponent(url.pathname.slice("/operations/".length)),
      )

      reply(
        response,
        saved ? 200 : 404,
        saved ?? { error: "Operation not committed" },
      )

      return
    }

    if (request.method !== "POST" || url.pathname !== "/drafts") {
      reply(response, 404, { error: "Not found" })

      return
    }

    const command = parseCommand(await body(request))

    if (request.headers["idempotency-key"] !== command.operationId) {
      reply(response, 400, {
        error: "Idempotency key must match command.operationId",
      })

      return
    }

    requests++
    const previous = records.get(command.operationId)

    if (previous) {
      reply(
        response,
        sameCommand(previous, command) ? 200 : 409,
        sameCommand(previous, command)
          ? previous
          : { error: "Operation ID already belongs to a different command" },
      )

      return
    }

    if (failNext) {
      failNext = false
      reply(response, 503, {
        error: "Temporary save failure; retry the same operation",
      })

      return
    }

    const receipt: Receipt = {
      ...command,
      receipt: `receipt-${records.size + 1}`,
    }

    // Commit and idempotency record are atomic in this single-process pilot.
    // A production backend needs a durable uniqueness constraint/transaction.
    records.set(command.operationId, receipt)
    committed.resolve(receipt)

    if (options.holdFirstAcknowledgement && !held) {
      held = true
      await acknowledgement.promise
    }

    reply(response, 201, receipt)
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      reply(response, 400, {
        error:
          error instanceof TypeError || error instanceof SyntaxError
            ? error.message
            : "Invalid request",
      })
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const address = server.address()

  if (address === null || typeof address === "string")
    throw new Error("Expected a loopback TCP address")

  return {
    url: `http://127.0.0.1:${address.port}`,
    committed: committed.promise,
    get commits() {
      return records.size
    },
    get requests() {
      return requests
    },
    releaseAcknowledgement() {
      acknowledgement.resolve()
    },
    async close() {
      acknowledgement.resolve()
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      })
    },
  }
}
