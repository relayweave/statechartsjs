import { fileURLToPath } from "node:url"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import { thirdPartyNotices } from "./build/third-party-notices"

export default defineConfig({
  plugins: [
    react(),
    thirdPartyNotices({
      licenseFiles: {
        // Ships without a license file; its source headers point to the MIT
        // license at the root of the facebook/react repository.
        "react-compiler-runtime": fileURLToPath(
          new URL(
            "build/licenses/react-compiler-runtime.LICENSE",
            import.meta.url,
          ),
        ),
      },
    }),
  ],
  base: "./",
  root: "src/app",
  build: {
    outDir: "../../dist/app",
    emptyOutDir: true,
  },
  server: {
    host: "127.0.0.1",
    proxy: process.env.STATECHARTS_EXPLORER_API
      ? {
          "/api": {
            target: process.env.STATECHARTS_EXPLORER_API,
            changeOrigin: false,
          },
        }
      : undefined,
  },
})
