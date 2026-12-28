import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "vendor-react",
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
            },
            { name: "vendor-graph", test: /node_modules[\\/]@xyflow[\\/]/ },
            {
              name: "vendor-query",
              test: /node_modules[\\/]@tanstack[\\/]query-core[\\/]/,
            },
          ],
        },
      },
    },
  },
  server: { host: "127.0.0.1" },
  preview: { host: "127.0.0.1" },
})
