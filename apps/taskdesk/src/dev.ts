import { createServer } from "vite"

// Effectful development composition root; production never imports Vite.
await import("./main.js")
const web = await createServer()

await web.listen()
web.printUrls()

const shutdown = (): void => {
  void web.close().catch((error: unknown) => console.error(error))
}

process.once("SIGINT", shutdown)
process.once("SIGTERM", shutdown)
