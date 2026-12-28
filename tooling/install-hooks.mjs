#!/usr/bin/env node
// Installs the Git hooks when the workspace is a Git checkout; installs from a
// tarball or a bare export have nothing to hook into.
import { spawnSync } from "node:child_process"

const inGitCheckout =
  spawnSync("git", ["rev-parse", "--git-dir"], { stdio: "ignore" }).status === 0

if (inGitCheckout) {
  const result = spawnSync("lefthook", ["install"], {
    stdio: "inherit",
    shell: process.platform === "win32",
  })

  process.exitCode = result.status ?? 1
}
