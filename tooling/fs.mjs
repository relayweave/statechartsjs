#!/usr/bin/env node
// Portable file operations for package scripts, so builds and cleans behave the
// same in every shell (POSIX shells, cmd.exe, PowerShell) without `rm`/`cp`.
//
//   node ../../tooling/fs.mjs rm <path>...          remove files or directories
//   node ../../tooling/fs.mjs cp <file> <file>      copy one file to a new path
//   node ../../tooling/fs.mjs cp "<dir>/*.ext" <dir>  copy every match into a directory
//
// A path may use `*` in its final segment (`*.tgz`, `src/ui/*.css`); quote it so
// the shell leaves expansion to this script.
import { cpSync, mkdirSync, readdirSync, rmSync } from "node:fs"
import { basename, dirname, join } from "node:path"

/** Expands a final-segment `*` pattern against the file system. */
function expand(pattern) {
  const name = basename(pattern)

  if (!name.includes("*")) {
    return [pattern]
  }

  const matcher = new RegExp(
    `^${name
      .split("*")
      .map((part) => part.replaceAll(/[$()+.?[\\\]^{|}]/g, String.raw`\$&`))
      .join(".*")}$`,
  )
  const dir = dirname(pattern)

  return readdirSync(dir)
    .filter((entry) => matcher.test(entry))
    .map((entry) => join(dir, entry))
}

const [command, ...args] = process.argv.slice(2)

if (command === "rm" && args.length > 0) {
  for (const target of args.flatMap((path) => expand(path))) {
    rmSync(target, { recursive: true, force: true })
  }
} else if (command === "cp" && args.length === 2) {
  const [from, to] = args

  if (basename(from).includes("*")) {
    const sources = expand(from)

    if (sources.length === 0) {
      throw new Error(`No files match ${from}`)
    }

    mkdirSync(to, { recursive: true })

    for (const source of sources) {
      cpSync(source, join(to, basename(source)))
    }
  } else {
    mkdirSync(dirname(to), { recursive: true })
    cpSync(from, to)
  }
} else {
  console.error("usage: fs.mjs rm <path>... | fs.mjs cp <from> <to>")
  process.exitCode = 2
}
