import { spawn } from "node:child_process"
import { lstat, readFile, readdir, writeFile } from "node:fs/promises"
import { basename, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import {
  launchDetached,
  startExplorerServer,
} from "@relayweave/statecharts-explorer/server"
import type {
  DetachedSpawn,
  ExplorerServer,
} from "@relayweave/statecharts-explorer/server"
import { tsImport } from "tsx/esm/api"
import {
  formatVerificationReport,
  parseVerificationReport,
} from "@relayweave/statecharts/verification"
import type {
  CheckDefinition,
  VerificationReport,
} from "@relayweave/statecharts/verification"

export type CliIO = {
  cwd?: string
  stdout?: (text: string) => void
  stderr?: (text: string) => void
  openBrowser?: (url: string) => Promise<void>
  waitUntilShutdown?: (server: ExplorerServer) => Promise<void>
  /** Starts the platform's URL opener; replaced by tests to simulate a missing opener. */
  spawn?: DetachedSpawn
}

const manifest = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string }
const version = manifest.version
const excluded = new Set([
  "node_modules",
  ".git",
  "dist",
  ".tools",
  ".turbo",
  "coverage",
])

/** A flag a command accepts. `value` names its argument in help output and error messages. */
interface FlagSpec {
  readonly name: string
  readonly value?: { readonly placeholder: string; readonly noun: string }
  readonly help: string
}

interface CommandSpec {
  readonly usage: string
  readonly summary: string
  readonly flags: readonly FlagSpec[]
  readonly notes: string
}

const helpFlag = {
  name: "-h, --help",
  help: "Show this help.",
} as const satisfies FlagSpec

const commands = {
  check: {
    usage: "statecharts check [files or directories...] [options]",
    summary:
      "Runs bounded verification. Without paths, every *.check.ts file below the current directory is checked; each path is a *.check.ts file or a directory searched recursively.",
    flags: [
      {
        name: "--json",
        help: "Print the report envelope as JSON instead of text.",
      },
      {
        name: "--out",
        value: { placeholder: "FILE", noun: "a file path" },
        help: "Also write the JSON envelope to FILE.",
      },
    ],
    notes:
      "Exit codes: 0 when every report is bounded, 1 when a check is violated, 2 when a report is incomplete or a file cannot be loaded or used.",
  },
  visualize: {
    usage: "statecharts visualize [options]",
    summary:
      "Serves the explorer for *.machine.ts and *.scenarios.ts files on 127.0.0.1, prints its URL and keeps running until interrupted (Ctrl+C).",
    flags: [
      {
        name: "--root",
        value: { placeholder: "DIR", noun: "a directory" },
        help: 'Directory to scan, relative to the current directory. Overrides "root" in statecharts.config.json. Default: src.',
      },
      {
        name: "--port",
        value: { placeholder: "N", noun: "a port" },
        help: "TCP port, 0 to 65535. Default: 0, which picks a free port.",
      },
      {
        name: "--no-open",
        help: "Do not open a browser.",
      },
      {
        name: "--no-watch",
        help: "Do not rescan when files change.",
      },
    ],
    notes:
      'Configuration: statecharts.config.json in the current directory accepts "root", "disruptionEvents", "endings" and "editor". Every key is optional; unknown keys are errors.',
  },
} as const satisfies Record<string, CommandSpec>

type CommandName = keyof typeof commands

const isCommand = (name: string): name is CommandName =>
  Object.hasOwn(commands, name)

const flagLabel = (flag: FlagSpec): string =>
  flag.value ? `${flag.name} ${flag.value.placeholder}` : flag.name

const commandHelp = (name: CommandName): string => {
  const command: CommandSpec = commands[name]
  const flags = [...command.flags, helpFlag]
  const width = Math.max(...flags.map((flag) => flagLabel(flag).length))

  return [
    `Usage: ${command.usage}`,
    "",
    command.summary,
    "",
    "Options:",
    ...flags.map((flag) => `  ${flagLabel(flag).padEnd(width)}  ${flag.help}`),
    "",
    command.notes,
    "",
  ].join("\n")
}

const generalHelp = (): string =>
  [
    "Usage: statecharts <command> [options]",
    "",
    "Commands:",
    "  check [files or directories...]  Run bounded verification files (*.check.ts).",
    "  visualize                        Explore machines and scenarios in the browser.",
    "  help [command]                   Show help for a command.",
    "",
    "Options:",
    "  -h, --help                       Show help. Use `statecharts <command> --help` for a command's options.",
    "  -v, --version                    Print the version.",
    "",
  ].join("\n")

type ParsedFlags =
  | {
      readonly flags: ReadonlyMap<string, string | true>
      readonly positionals: readonly string[]
    }
  | { readonly error: string }

/** Parses `--flag`, `--flag value` and `--flag=value` against a command's flags. */
function parseFlags(
  name: CommandName,
  args: readonly string[],
  unknownOption: string,
): ParsedFlags {
  const known = new Map<string, FlagSpec>(
    commands[name].flags.map((flag: FlagSpec) => [flag.name, flag]),
  )
  const flags = new Map<string, string | true>()
  const positionals: string[] = []

  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!

    if (!arg.startsWith("-")) {
      positionals.push(arg)
      continue
    }

    const equals = arg.startsWith("--") ? arg.indexOf("=") : -1
    const flagName = equals === -1 ? arg : arg.slice(0, equals)
    const flag = known.get(flagName)

    if (!flag) return { error: `${unknownOption}: ${arg}` }

    if (!flag.value) {
      if (equals !== -1) return { error: `${flagName} does not take a value` }
      flags.set(flagName, true)
      continue
    }

    const value = equals === -1 ? args[++index] : arg.slice(equals + 1)

    if (!value || (equals === -1 && value.startsWith("-")))
      return { error: `${flagName} requires ${flag.value.noun}` }

    flags.set(flagName, value)
  }

  return { flags, positionals }
}

const isCheck = (value: unknown): value is CheckDefinition =>
  !!value &&
  typeof value === "object" &&
  (value as CheckDefinition).kind === "relayweave.check.v1" &&
  typeof (value as CheckDefinition).name === "string" &&
  typeof (value as CheckDefinition).run === "function"

async function discover(
  root: string,
  args: readonly string[],
): Promise<string[]> {
  const files = new Set<string>()
  const visit = async (path: string): Promise<void> => {
    const entries = await readdir(path, { withFileTypes: true })

    entries.sort((a, b) => a.name.localeCompare(b.name))

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const child = join(path, entry.name)

      if (entry.isDirectory()) {
        if (!excluded.has(entry.name)) await visit(child)
      } else if (entry.isFile() && entry.name.endsWith(".check.ts"))
        files.add(child)
    }
  }

  if (!args.length) {
    await visit(root)
  } else {
    for (const arg of args) {
      const target = resolve(root, arg)
      const targetStat = await lstat(target).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          throw new Error(`No such file or directory: ${arg}`, {
            cause: error,
          })

        throw error
      })

      if (targetStat.isSymbolicLink())
        throw new Error(`Symbolic links are not allowed: ${arg}`)

      if (targetStat.isDirectory()) {
        if (!excluded.has(basename(target))) await visit(target)
      } else if (targetStat.isFile() && target.endsWith(".check.ts")) {
        files.add(target)
      } else {
        throw new Error(`Expected a .check.ts file or directory: ${arg}`)
      }
    }
  }

  return [...files].toSorted((a, b) => a.localeCompare(b))
}

const reason = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export async function runCli(
  argv: readonly string[],
  io: CliIO = {},
): Promise<number> {
  const stdout = io.stdout ?? ((text) => process.stdout.write(text))
  const stderr = io.stderr ?? ((text) => process.stderr.write(text))
  const [first, ...rest] = argv

  if (first === undefined) {
    stderr(generalHelp())

    return 2
  }

  if (first === "--help" || first === "-h") {
    stdout(generalHelp())

    return 0
  }

  if (first === "--version" || first === "-v") {
    stdout(`${version}\n`)

    return 0
  }

  if (first === "help") {
    const topic = rest[0]

    if (topic === undefined) {
      stdout(generalHelp())

      return 0
    }

    if (!isCommand(topic)) {
      stderr(`Unknown command: ${topic}\n${generalHelp()}`)

      return 2
    }

    stdout(commandHelp(topic))

    return 0
  }

  if (!isCommand(first)) {
    stderr(
      first.startsWith("-")
        ? `Unknown option: ${first}\n${generalHelp()}`
        : `Unknown command: ${first}\n${generalHelp()}`,
    )

    return 2
  }

  if (rest.includes("--help") || rest.includes("-h")) {
    stdout(commandHelp(first))

    return 0
  }

  const cwd = resolve(io.cwd ?? process.cwd())

  const parsed = parseFlags(
    first,
    rest,
    first === "visualize" ? "Unknown visualize option" : "Unknown option",
  )

  if ("error" in parsed) {
    stderr(`${parsed.error}\nRun \`statecharts ${first} --help\` for usage.\n`)

    return 2
  }

  return first === "visualize"
    ? visualize(parsed, cwd, io, stdout, stderr)
    : check(parsed, cwd, stdout, stderr)
}

async function visualize(
  parsed: Exclude<ParsedFlags, { error: string }>,
  cwd: string,
  io: CliIO,
  stdout: (text: string) => void,
  stderr: (text: string) => void,
): Promise<number> {
  const { flags, positionals } = parsed
  const root = flags.get("--root")
  const portText = flags.get("--port")
  let port: number | undefined

  if (positionals.length) {
    stderr(
      `Unexpected argument: ${positionals[0]}\nRun \`statecharts visualize --help\` for usage.\n`,
    )

    return 2
  }

  if (typeof portText === "string") {
    port = Number(portText)

    if (
      !/^\d+$/.test(portText) ||
      !Number.isSafeInteger(port) ||
      port > 65535
    ) {
      stderr("--port must be an integer from 0 to 65535\n")

      return 2
    }
  }

  try {
    const server = await startExplorerServer({
      cwd,
      ...(typeof root === "string" ? { root } : {}),
      ...(port === undefined ? {} : { port }),
      watch: !flags.has("--no-watch"),
      log: (line) => stderr(`${line}\n`),
    })

    stdout(`${server.url}\n`)

    if (!flags.has("--no-open")) {
      try {
        await (
          io.openBrowser ?? ((url) => openBrowser(url, io.spawn ?? spawn))
        )(server.url)
      } catch {
        stderr(
          `Could not open a browser; open ${server.url} yourself (use --no-open to skip)\n`,
        )
      }
    }

    if (io.waitUntilShutdown) await io.waitUntilShutdown(server)
    else await waitForShutdown(server)

    return 0
  } catch (error) {
    stderr(
      `Explorer failed: ${
        (error as NodeJS.ErrnoException).code === "EADDRINUSE" && port
          ? `port ${port} is already in use. Pass --port 0 to pick a free port, or choose another with --port N.`
          : reason(error)
      }\n`,
    )

    return 2
  }
}

async function check(
  parsed: Exclude<ParsedFlags, { error: string }>,
  cwd: string,
  stdout: (text: string) => void,
  stderr: (text: string) => void,
): Promise<number> {
  const out = parsed.flags.get("--out")
  let paths: string[]

  try {
    paths = await discover(cwd, parsed.positionals)
  } catch (error) {
    stderr(`Discovery failed: ${reason(error)}\n`)

    return 2
  }

  if (!paths.length) {
    stderr("No .check.ts files found.\n")

    return 2
  }

  try {
    const reports: VerificationReport[] = []
    let violated = false
    let operationalError = false

    for (const file of paths) {
      try {
        const loaded = await tsImport(
          pathToFileURL(resolve(file)).href,
          import.meta.url,
        )
        const defaults: unknown = loaded.default
        const definitions = Array.isArray(defaults) ? defaults : [defaults]

        if (
          !definitions.length ||
          definitions.some((definition) => !isCheck(definition))
        )
          throw new Error(
            "default export must be a CheckDefinition or non-empty array of CheckDefinitions",
          )

        for (const definition of definitions as CheckDefinition[]) {
          const report = parseVerificationReport(await definition.run())

          reports.push(report)

          if (report.status === "violated") violated = true
          else if (report.status === "incomplete") operationalError = true
        }
      } catch (error) {
        operationalError = true
        stderr(`${file}: ${reason(error)}\n`)
      }
    }

    const envelope = { version: 1 as const, reports }

    if (typeof out === "string")
      await writeFile(
        resolve(cwd, out),
        `${JSON.stringify(envelope, null, 2)}\n`,
        "utf8",
      )

    if (parsed.flags.has("--json"))
      stdout(`${JSON.stringify(envelope, null, 2)}\n`)
    else
      for (const report of reports)
        stdout(`${formatVerificationReport(report)}\n`)

    return operationalError ? 2 : violated ? 1 : 0
  } catch (error) {
    stderr(`CLI failed: ${reason(error)}\n`)

    return 2
  }
}

/** Opens `url` with the platform's opener; rejects when the opener cannot be started. */
async function openBrowser(
  url: string,
  spawnProcess: DetachedSpawn,
): Promise<void> {
  const command =
    process.platform === "win32"
      ? "cmd"
      : process.platform === "darwin"
        ? "open"
        : "xdg-open"
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url]

  await launchDetached(spawnProcess, command, args)
}

async function waitForShutdown(server: ExplorerServer): Promise<void> {
  const { promise, resolve: stopped } = Promise.withResolvers<void>()
  const stop = () => {
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
    void server.close().finally(stopped)
  }

  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
  await promise
}
