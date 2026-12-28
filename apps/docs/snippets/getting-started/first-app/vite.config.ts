import { defineConfig } from "vite"
import { createNotesApi } from "./src/notes-api.ts"

const handle = createNotesApi()

export default defineConfig({
  plugins: [
    {
      name: "notes-api",
      configureServer(server) {
        server.middlewares.use("/api/notes", (request, response) => {
          let body = ""

          request.on("data", (chunk) => (body += chunk))
          request.on("end", () => {
            // Wait a moment so "Saving…" and Cancel are visible.
            setTimeout(() => {
              const result = handle(body)

              response.statusCode = result.status
              response.setHeader("content-type", "application/json")
              response.end(result.body)
            }, 800)
          })
        })
      },
    },
  ],
})
