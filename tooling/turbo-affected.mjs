#!/usr/bin/env node
// Runs `turbo run <tasks> --affected` against the commits that have not been
// pushed yet. Turbo's default base is the local `main`, which selects nothing
// when you work on `main` itself; the upstream (or `origin/main` for a branch
// without one) is what a push will actually change.
import { spawnSync } from "node:child_process"

const git = (...args) => {
  const result = spawnSync("git", args, { encoding: "utf8" })

  return result.status === 0 ? result.stdout.trim() : undefined
}

const base =
  process.env.TURBO_SCM_BASE ??
  git("rev-parse", "--verify", "--quiet", "@{upstream}") ??
  git("merge-base", "HEAD", "origin/main") ??
  "main"

const result = spawnSync(
  "turbo",
  ["run", ...process.argv.slice(2), "--affected"],
  {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, TURBO_SCM_BASE: base },
  },
)

// Run through `pnpm run`, which puts the workspace's turbo on PATH.
if (result.error) console.error(`Could not run turbo: ${result.error.message}`)
process.exitCode = result.status ?? 1
