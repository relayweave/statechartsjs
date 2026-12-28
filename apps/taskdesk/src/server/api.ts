import { Hono } from "hono"
import { operationSchema } from "../shared/contracts.js"
import { StoreError, type TaskdeskStore } from "./store.js"

const errorResponse = (message: string, status: 400 | 404 | 409 | 413 | 500) =>
  Response.json({ error: message }, { status })

export function createApi({
  store,
  allowedOrigins = [
    "http://127.0.0.1:5361",
    "http://localhost:5361",
    "http://127.0.0.1:5360",
    "http://localhost:5360",
  ],
}: {
  store: TaskdeskStore
  allowedOrigins?: string[]
}): Hono {
  const app = new Hono()

  app.use("/api/*", async (context, next) => {
    if (
      !["localhost", "127.0.0.1", "[::1]"].includes(
        new URL(context.req.url).hostname,
      )
    )
      return errorResponse("Only loopback hosts are allowed", 409)
    await next()
  })
  app.onError(() =>
    errorResponse("Unable to read the local task database", 500),
  )
  app.get("/api/workspace", (context) => context.json(store.workspace()))
  app.get("/api/operations/:operationId", (context) => {
    const receipt = store.operation(context.req.param("operationId"))

    return receipt
      ? context.json(receipt)
      : errorResponse("Operation not found", 404)
  })
  app.post("/api/commands", async (context) => {
    const origin = context.req.header("Origin")

    if (origin && !allowedOrigins.includes(origin))
      return errorResponse("Origin is not allowed", 409)

    if (
      !(context.req.header("Content-Type") ?? "")
        .toLowerCase()
        .startsWith("application/json")
    )
      return errorResponse("Content-Type must be application/json", 400)
    const key = context.req.header("Idempotency-Key")

    if (!key || key.length > 100)
      return errorResponse("A valid Idempotency-Key is required", 400)
    const length = Number(context.req.header("Content-Length") ?? 0)

    if (length > 64 * 1024)
      return errorResponse("Request body is too large", 413)

    try {
      const reader = context.req.raw.body?.getReader()

      if (!reader) return errorResponse("Invalid JSON request body", 400)
      const chunks: Uint8Array[] = []
      let total = 0

      while (true) {
        const part = await reader.read()

        if (part.done) break
        total += part.value.byteLength

        if (total > 64 * 1024) {
          await reader.cancel()

          return errorResponse("Request body is too large", 413)
        }

        chunks.push(part.value)
      }

      const bytes = new Uint8Array(total)
      let offset = 0

      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }

      const body: unknown = JSON.parse(new TextDecoder().decode(bytes))
      const parsed = operationSchema.safeParse(body)

      if (!parsed.success)
        return errorResponse("Invalid operation payload", 400)

      if (parsed.data.operationId !== key)
        return errorResponse("Idempotency-Key must match operationId", 400)

      return context.json(store.execute(parsed.data))
    } catch (error) {
      if (error instanceof StoreError)
        return errorResponse(error.message, error.status)

      if (error instanceof SyntaxError || error instanceof TypeError)
        return errorResponse("Invalid JSON request body", 400)

      return errorResponse("Unable to commit operation", 500)
    }
  })
  app.all("/api/*", () => errorResponse("API route not found", 404))
  app.notFound(() => errorResponse("Not found", 404))

  return app
}
