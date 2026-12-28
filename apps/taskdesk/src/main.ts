import { mkdirSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { serve } from "@hono/node-server"
import { serveStatic } from "@hono/node-server/serve-static"
import { Hono } from "hono"
import { createApi } from "./server/api.js"
import { createStore } from "./server/store.js"

function readConfig(env: NodeJS.ProcessEnv): {
  port: number
  database: string
} {
  const port =
    env.TASKDESK_PORT === undefined ? 5360 : Number(env.TASKDESK_PORT)

  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("TASKDESK_PORT must be an integer from 1 to 65535")

  return {
    port,
    database: resolve(
      env.TASKDESK_DATABASE ??
        fileURLToPath(
          new URL("../../../.tools/taskdesk/tasks.sqlite", import.meta.url),
        ),
    ),
  }
}

function main(): void {
  const config = readConfig(process.env)

  mkdirSync(dirname(config.database), { recursive: true })
  const store = createStore({ path: config.database })
  const app = new Hono()
  const clientDirectory = fileURLToPath(
    new URL("../dist/client/", import.meta.url),
  )

  app.route(
    "/",
    createApi({
      store,
      allowedOrigins: [
        `http://127.0.0.1:${config.port}`,
        `http://localhost:${config.port}`,
        "http://127.0.0.1:5361",
        "http://localhost:5361",
      ],
    }),
  )
  app.use("*", serveStatic({ root: clientDirectory }))
  app.get("*", (context) => {
    return context.html(
      readFileSync(resolve(clientDirectory, "index.html"), "utf8"),
    )
  })
  const server = serve(
    { fetch: app.fetch, hostname: "127.0.0.1", port: config.port },
    (info) => {
      console.log(`Taskdesk listening on http://127.0.0.1:${info.port}`)
    },
  )
  let closed = false
  const shutdown = () => {
    if (closed) return
    closed = true
    server.close(() => store.close())
  }

  process.once("SIGINT", shutdown)
  process.once("SIGTERM", shutdown)
}

main()
