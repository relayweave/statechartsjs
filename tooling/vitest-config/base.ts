import { defineConfig } from "vitest/config"

export const sharedVitestConfig = defineConfig({
  test: {
    clearMocks: true,
    globals: false,
    passWithNoTests: false,
    restoreMocks: true,
    include: ["**/*.{test,spec}.{ts,tsx}"],
    exclude: [
      "**/.git/**",
      "**/.tools/**",
      "**/.omp-run/**",
      "**/coverage/**",
      "**/dist/**",
      "**/node_modules/**",
      "**/playwright-report/**",
    ],
  },
})
