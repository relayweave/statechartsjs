import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist/client", emptyOutDir: true },
  server: {
    host: "127.0.0.1",
    port: 5361,
    strictPort: true,
    proxy: {
      "/api": `http://127.0.0.1:${process.env.TASKDESK_PORT ?? "5360"}`,
    },
  },
  preview: { host: "127.0.0.1" },
})
