import { sharedVitestConfig } from "@relayweave/vitest-config/base"
import { defineConfig, mergeConfig } from "vitest/config"

export default mergeConfig(
  sharedVitestConfig,
  defineConfig({
    resolve: { tsconfigPaths: true },
    test: {
      exclude: ["**/.output/**", "**/.nitro/**", "**/.tanstack/**"],
    },
  }),
)
