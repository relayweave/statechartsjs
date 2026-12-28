import { glob } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import { tanstackStart } from "@tanstack/react-start/plugin/vite"
import react from "@vitejs/plugin-react"
import { getSlugs } from "fumadocs-core/source"
import { fumadocsMdx } from "fumadocs-mdx/vite"
import { nitro } from "nitro/vite"
import { defineConfig, runnerImport } from "vite"
import { getPageImageUrl } from "./src/lib/shared"
import type * as SourceModule from "./src/lib/source"

// TanStack Start prerenders responses as text and requests trailing slashes, so
// binary OG images and the Markdown/LLM files are prerendered through Nitro.
const nitroRoutes: string[] = []

for await (const entry of glob("**/*.{md,mdx}", { cwd: "content/docs" })) {
  nitroRoutes.push(getPageImageUrl({ slugs: getSlugs(entry) }).url)
}

// The config is loaded without the app's Vite plugins.
const { docsLlms } = (
  await runnerImport<typeof SourceModule>("./src/lib/source.ts", {
    plugins: [fumadocsMdx()],
    resolve: { tsconfigPaths: true },
  })
).module

nitroRoutes.push(...(await docsLlms.files()))

export default defineConfig({
  server: { host: "127.0.0.1", port: 3000 },
  plugins: [
    fumadocsMdx({
      globalOptions: {
        mdxOptions: {
          // Leaf components (cards, demos, diagrams) carry props, not prose:
          // keep them out of the search index instead of indexing their source.
          remarkStructureOptions: { filterElement: () => false },
        },
      },
    }),
    tailwindcss(),
    tanstackStart({
      spa: {
        enabled: true,
        prerender: { enabled: true, crawlLinks: true },
      },
      pages: [{ path: "/docs" }, { path: "/api/search" }],
    }),
    react(),
    nitro({ prerender: { routes: nitroRoutes } }),
  ],
  resolve: {
    tsconfigPaths: true,
    // MDX content sits outside tsconfig `include`, so snippet imports need an alias.
    alias: {
      "@snippets": fileURLToPath(new URL("snippets", import.meta.url)),
      tslib: "tslib/tslib.es6.js",
    },
  },
})
