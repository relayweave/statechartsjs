import { createServer } from "node:http"
import { spawn } from "node:child_process"
import type { IncomingMessage, ServerResponse } from "node:http"
import { existsSync } from "node:fs"
import { lstat, readFile, readdir } from "node:fs/promises"
import { dirname, extname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { randomUUID } from "node:crypto"
import { register } from "tsx/esm/api"
import { createExplorerProject } from "../index.js"
import type { ExplorerConfig, ExplorerProject, LoadedModule } from "../index.js"
import { createTreeWatchSource, nodeDirectoryHost } from "./watch.js"
import type { ExplorerWatchHandle, ExplorerWatchSource } from "./watch.js"

export type {
  ExplorerWatchHandle,
  ExplorerWatchSource,
  ExplorerWatchTarget,
} from "./watch.js"

/** The part of a spawned child process that {@link launchDetached} uses. */
export interface DetachedChild {
  on(event: "error", listener: (error: Error) => void): unknown
  once(event: "spawn", listener: () => void): unknown
  unref(): void
}

/** Starts `command` without a shell; `child_process.spawn` satisfies it. */
export type DetachedSpawn = (
  command: string,
  args: readonly string[],
  options: {
    readonly cwd?: string
    readonly stdio: "ignore"
    readonly shell: false
    readonly detached: true
  },
) => DetachedChild

/**
 * Starts `command` detached from this process. Resolves once the process has
 * started and rejects when it cannot be started (for example, the command is not
 * installed), instead of letting the failure escape as an unhandled event.
 */
export function launchDetached(
  spawnProcess: DetachedSpawn,
  command: string,
  args: readonly string[],
  cwd?: string,
): Promise<void> {
  return new Promise((resolveStart, reject) => {
    const child = spawnProcess(command, args, {
      ...(cwd === undefined ? {} : { cwd }),
      stdio: "ignore",
      shell: false,
      detached: true,
    })

    child.on("error", reject)
    child.once("spawn", () => {
      child.unref()
      resolveStart()
    })
  })
}

export interface ExplorerServerOptions {
  readonly cwd: string
  readonly root?: string
  readonly port?: number
  readonly watch?: boolean
  readonly appDir?: string
  /** Receives one line per rescan, watcher problem and failed request. */
  readonly log?: (line: string) => void
  /** Replaces the file-system watcher; tests inject their own to deliver changes deterministically. */
  readonly watcher?: ExplorerWatchSource
  /** Replaces the process launcher used for the config's `editor` command. */
  readonly spawn?: DetachedSpawn
}

export interface ExplorerServer {
  readonly url: string
  rescan(): Promise<void>
  close(): Promise<void>
}

const excluded = new Set([
  "node_modules",
  ".git",
  "dist",
  ".tools",
  ".turbo",
  "coverage",
])
const mimeTypes: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
}
const explorerPackage = JSON.parse(
  await readFile(new URL("../../package.json", import.meta.url), "utf8"),
) as { version: string }

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  })
  response.end(JSON.stringify(value))
}

const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Describes why a module failed to load: the message with project-relative
 * paths and the first project source location in it or in the stack, which for
 * an error thrown by an imported helper is the throw site rather than the import.
 */
function moduleError(
  error: unknown,
  moduleFile: string,
  cwd: string,
): { message: string; file?: string; line?: number } {
  const raw = errorMessage(error)
  const trace = error instanceof Error ? `${raw}\n${error.stack ?? ""}` : raw
  const escaped = cwd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const location = new RegExp(
    `(?:file://)?(${escaped}[\\\\/][^\\s():?]+)(?:\\?[^\\s():]*)?:(\\d+):\\d+`,
    "g",
  )
  const prefix = new RegExp(`(?:file://)?${escaped}[\\\\/]`, "g")
  const message = raw.replace(prefix, "")

  for (const [, file, line] of trace.matchAll(location)) {
    if (file!.split(/[\\/]/).includes("node_modules")) continue

    return {
      message,
      ...(file === moduleFile
        ? {}
        : { file: relative(cwd, file!).split(sep).join("/") }),
      line: Number(line),
    }
  }

  return { message }
}

async function walk(root: string): Promise<string[]> {
  const files: string[] = []
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true })

    for (const entry of entries.toSorted((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (entry.isSymbolicLink()) continue
      const path = join(directory, entry.name)

      if (entry.isDirectory()) {
        if (!excluded.has(entry.name)) await visit(path)
      } else if (
        entry.isFile() &&
        (entry.name.endsWith(".machine.ts") ||
          entry.name.endsWith(".scenarios.ts"))
      ) {
        files.push(path)
      }
    }
  }

  try {
    await visit(root)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }

  return files
}

export interface LoadedExplorerConfig {
  root: string
  editor?: readonly string[]
  config: ExplorerConfig
}

export async function loadExplorerConfig(
  cwd: string,
): Promise<LoadedExplorerConfig> {
  let source: string

  try {
    source = await readFile(join(cwd, "statecharts.config.json"), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { root: "src", config: { disruptionEvents: [], endings: {} } }

    throw error
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(source)
  } catch (error) {
    throw new TypeError(`statecharts.config.json: ${errorMessage(error)}`, {
      cause: error,
    })
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new TypeError("statecharts.config.json: expected an object")
  const value = parsed as Record<string, unknown>
  const allowed = new Set(["root", "disruptionEvents", "endings", "editor"])

  for (const key of Object.keys(value))
    if (!allowed.has(key))
      throw new TypeError(`statecharts.config.json.${key}: unknown key`)

  const root = value.root ?? "src"

  if (typeof root !== "string" || !root.trim())
    throw new TypeError(
      "statecharts.config.json.root: expected a nonempty string",
    )
  const disruptionEvents = value.disruptionEvents ?? []

  if (
    !Array.isArray(disruptionEvents) ||
    disruptionEvents.some((event) => typeof event !== "string")
  )
    throw new TypeError(
      "statecharts.config.json.disruptionEvents: expected an array of strings",
    )
  const endings = value.endings ?? {}

  if (!endings || typeof endings !== "object" || Array.isArray(endings))
    throw new TypeError("statecharts.config.json.endings: expected an object")
  let editor: string[] | undefined

  if (value.editor !== undefined) {
    if (
      !Array.isArray(value.editor) ||
      value.editor.length === 0 ||
      value.editor[0] === ""
    )
      throw new TypeError(
        "statecharts.config.json.editor: expected a nonempty argv template",
      )
    editor = []

    for (const part of value.editor) {
      if (typeof part !== "string")
        throw new TypeError(
          "statecharts.config.json.editor: expected a nonempty argv template",
        )
      editor.push(part)
    }
  }

  const events: string[] = []

  for (const event of disruptionEvents) {
    if (typeof event !== "string")
      throw new TypeError(
        "statecharts.config.json.disruptionEvents: expected an array of strings",
      )
    events.push(event)
  }

  const endingTones: Record<string, "success" | "failure" | "neutral"> = {}

  for (const [key, tone] of Object.entries(endings)) {
    if (
      !key ||
      (tone !== "success" && tone !== "failure" && tone !== "neutral")
    )
      throw new TypeError(
        `statecharts.config.json.endings.${key}: expected success, failure, or neutral`,
      )
    endingTones[key] = tone
  }

  return {
    root,
    ...(editor ? { editor } : {}),
    config: { disruptionEvents: events, endings: endingTones },
  }
}

type ExplorerState =
  | {
      readonly ok: true
      readonly root: string
      /** False when the scan root does not exist (it was removed after startup). */
      readonly rootExists: boolean
      readonly project: ExplorerProject
      /** Source text of each scanned module, as read by the scan that built `project`. */
      readonly sources: ReadonlyMap<string, string>
      readonly editor?: readonly string[]
    }
  | {
      readonly ok: false
      /** `config` when `statecharts.config.json` is invalid; `scan` for any other failure. */
      readonly kind: "config" | "scan"
      readonly error: string
    }

const sourceFile = /\.(?:[cm]?[jt]sx?|json)$/

/** The default {@link ExplorerWatchSource}: one watcher per directory, events batched per debounce window. */
function watchFileSystem(
  log: ((line: string) => void) | undefined,
  debounceMs = 100,
): ExplorerWatchSource {
  return createTreeWatchSource({
    host: nodeDirectoryHost(excluded),
    debounce(run) {
      const timer = setTimeout(run, debounceMs)

      return () => clearTimeout(timer)
    },
    ...(log ? { log } : {}),
  })
}

/** The closest directory at or above `path` that exists, where a missing scan root would reappear. */
function nearestExisting(path: string): string {
  let directory = path

  while (!existsSync(directory) && dirname(directory) !== directory)
    directory = dirname(directory)

  return directory
}

export async function startExplorerServer(
  options: ExplorerServerOptions,
): Promise<ExplorerServer> {
  const cwd = resolve(options.cwd)
  const configPath = join(cwd, "statecharts.config.json")
  const appDir = resolve(
    options.appDir ?? fileURLToPath(new URL("../app/", import.meta.url)),
  )
  const watchSource = options.watcher ?? watchFileSystem(options.log)
  const spawnProcess = options.spawn ?? spawn
  const clients = new Set<ServerResponse>()
  const watchers = new Map<
    string,
    { readonly recursive: boolean; readonly handle: ExplorerWatchHandle }
  >()
  let latest: ExplorerState = {
    ok: false,
    kind: "scan",
    error: "Explorer has not scanned yet",
  }
  let scanPromise: Promise<void> | undefined
  let queued: { readonly files: Set<string>; done: Promise<void> } | undefined
  let started = false
  let serving = false
  let closed = false
  let scanRoot = cwd
  let dependencies: ReadonlySet<string> = new Set()

  const projectPath = (absolute: string): string =>
    relative(cwd, absolute).split(sep).join("/")

  const load = async (loaded: LoadedExplorerConfig): Promise<ExplorerState> => {
    const displayRoot = options.root ?? loaded.root
    const root = resolve(cwd, displayRoot)
    const rootName = `./${displayRoot.replace(/^\.\//, "")}`
    const pattern = `${displayRoot.replace(/^\.\//, "").replace(/\\/g, "/").replace(/\/$/, "")}/**/*.machine.ts`

    let rootExists = true

    try {
      const rootStat = await lstat(root)

      if (rootStat.isSymbolicLink() || !rootStat.isDirectory())
        throw new TypeError(
          `Explorer scan root must be a real directory: ${displayRoot}`,
        )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      rootExists = false

      // A root that vanishes while running shows an empty catalog; one that was
      // never there is a mistake worth stopping for.
      if (!started)
        throw new Error(
          `Explorer scan root does not exist: ${displayRoot}. Create it, set "root" in statecharts.config.json or pass --root.`,
          { cause: error },
        )
    }

    scanRoot = root
    const currentFiles = await walk(root)
    const imported = new Set<string>()
    const registered = register({
      namespace: `relayweave-explorer-${randomUUID()}`,
      onImport(url) {
        if (!url.startsWith("file:")) return
        const file = fileURLToPath(url)

        if (!file.split(sep).includes("node_modules")) imported.add(file)
      },
    })
    const modules: LoadedModule[] = []
    const sources = new Map<string, string>()

    try {
      for (const absolute of currentFiles) {
        const projectFile = projectPath(absolute)
        const relativeDir = relative(root, join(absolute, ".."))
          .split(sep)
          .join("/")
        const kind = absolute.endsWith(".machine.ts") ? "machine" : "scenarios"
        let source: string | undefined

        try {
          source = await readFile(absolute, "utf8")
          sources.set(projectFile, source)
          const exports = await registered.import(
            pathToFileURL(absolute).href,
            import.meta.url,
          )

          modules.push({
            file: projectFile,
            dir: relativeDir === "." ? "" : relativeDir,
            kind,
            source,
            exports,
          })
        } catch (error) {
          modules.push({
            file: projectFile,
            dir: relativeDir === "." ? "" : relativeDir,
            kind,
            ...(source === undefined ? {} : { source }),
            error: moduleError(error, absolute, cwd),
          })
        }
      }

      const project = createExplorerProject(modules, {
        root: rootName,
        pattern,
        config: loaded.config,
      })

      dependencies = imported

      return {
        ok: true,
        root: rootName,
        rootExists,
        project,
        sources,
        ...(loaded.editor ? { editor: loaded.editor } : {}),
      }
    } finally {
      await registered.unregister()
    }
  }

  /** Directories whose changes can alter a scan: the root, the config's directory and each imported module's directory. */
  const syncWatchers = (): void => {
    if (!serving || closed || options.watch === false) return
    const rootGone = latest.ok && !latest.rootExists
    const wanted = new Map<string, boolean>(
      rootGone ? [[nearestExisting(scanRoot), false]] : [[scanRoot, true]],
    )
    const insideRoot = (directory: string): boolean => {
      const path = relative(scanRoot, directory)

      return path !== ".." && !path.startsWith(`..${sep}`)
    }

    const add = (directory: string): void => {
      if (!insideRoot(directory)) wanted.set(directory, false)
    }

    add(cwd)

    for (const file of dependencies) add(dirname(file))

    for (const [directory, entry] of watchers) {
      if (wanted.get(directory) === entry.recursive) continue
      entry.handle.close()
      watchers.delete(directory)
    }

    for (const [directory, recursive] of wanted) {
      if (watchers.has(directory)) continue

      try {
        watchers.set(directory, {
          recursive,
          handle: watchSource({ directory, recursive }, onWatched),
        })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          options.log?.(
            `Explorer cannot watch ${directory}: ${errorMessage(error)}`,
          )
      }
    }
  }

  const scan = async (): Promise<void> => {
    let kind: "config" | "scan" = "config"

    try {
      const loaded = await loadExplorerConfig(cwd)

      kind = "scan"
      latest = await load(loaded)

      if (started && latest.ok)
        options.log?.(
          `Explorer rescanned ${plural(latest.project.catalog.machines.length, "machine")}`,
        )
    } catch (error) {
      if (!started) throw error
      options.log?.(`Explorer scan failed: ${errorMessage(error)}`)
      latest = { ok: false, kind, error: errorMessage(error) }
    }

    syncWatchers()
  }

  const runScan = (): Promise<void> => {
    if (!scanPromise) {
      scanPromise = scan().finally(() => {
        scanPromise = undefined
      })
    }

    return scanPromise
  }

  await runScan()
  started = true
  const awaitState = async (): Promise<ExplorerState> => {
    if (scanPromise) await scanPromise

    return latest
  }

  const sendChange = (files: string[]) => {
    const message = `event: change\ndata: ${JSON.stringify({ files: files.toSorted() })}\n\n`

    for (const client of clients) client.write(message)
  }

  /**
   * Rescans once the scan in flight (if any) has finished, so a change made
   * while it ran is never missed, and notifies clients of `files` afterwards.
   * Calls made before that scan starts share it.
   */
  const rescanFor = (files: readonly string[]): Promise<void> => {
    if (queued) {
      for (const file of files) queued.files.add(file)

      return queued.done
    }

    const batch = { files: new Set(files), done: Promise.resolve() }

    batch.done = (scanPromise ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        queued = undefined
        await runScan()

        if (batch.files.size > 0) sendChange([...batch.files])
      })
    queued = batch

    return batch.done
  }

  /** Whether a changed absolute path can alter what the scan loads. */
  const relevant = (path: string): boolean => {
    if (path === configPath || dependencies.has(path)) return true
    const inside = relative(scanRoot, path)

    if (inside === "") return true

    // While the root is missing, the directory that brings it back sits above it.
    if (latest.ok && !latest.rootExists && scanRoot.startsWith(`${path}${sep}`))
      return true

    if (inside === ".." || inside.startsWith(`..${sep}`)) return false

    if (inside.split(sep).some((segment) => excluded.has(segment))) return false

    // Extensionless paths are directories (or editor probe files): a moved or
    // removed directory takes its modules with it.
    return !extname(path) || sourceFile.test(path)
  }

  async function onWatched(paths: readonly string[]): Promise<void> {
    const files = paths.filter(relevant).map(projectPath)

    if (files.length === 0) return

    try {
      await rescanFor(files)
    } catch (error) {
      options.log?.(`Explorer rescan failed: ${errorMessage(error)}`)
    }
  }

  const server = createServer(async (request, response) => {
    try {
      const host = request.headers.host
      const address = server.address()
      const port =
        address && typeof address === "object"
          ? address.port
          : (options.port ?? 0)

      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
        response.writeHead(421).end()

        return
      }

      const origin = request.headers.origin

      if (request.method === "POST") {
        if (
          origin !== `http://127.0.0.1:${port}` &&
          origin !== `http://localhost:${port}`
        ) {
          json(response, 403, { error: "Cross-origin request rejected" })

          return
        }

        if (
          request.headers["content-type"]
            ?.split(";")[0]
            ?.trim()
            .toLowerCase() !== "application/json"
        ) {
          json(response, 415, {
            error: "Content-Type must be application/json",
          })

          return
        }
      }

      const rawPath = (request.url ?? "/").split("?")[0]!
      let decodedRawPath: string

      try {
        decodedRawPath = decodeURIComponent(rawPath)
      } catch {
        response.writeHead(400).end()

        return
      }

      if (decodedRawPath.split(/[\\/]/).includes("..")) {
        response.writeHead(403).end()

        return
      }

      const pathname = new URL(request.url ?? "/", `http://${host}`).pathname

      if (pathname === "/api/session" && request.method === "GET") {
        const state = await awaitState()

        json(response, 200, {
          version: explorerPackage.version,
          command: "statecharts visualize",
          watching: options.watch !== false,
          ...(state.ok
            ? { root: state.root, rootExists: state.rootExists }
            : { error: { kind: state.kind, message: state.error } }),
        })

        return
      }

      if (pathname === "/api/catalog" && request.method === "GET") {
        const state = await awaitState()

        if (state.ok) json(response, 200, state.project.catalog)
        else json(response, 422, { error: state.error })

        return
      }

      if (pathname === "/api/source" && request.method === "GET") {
        const key = new URL(
          request.url ?? "/",
          `http://${host}`,
        ).searchParams.get("machine")

        if (key === null) {
          json(response, 400, { error: "Expected a machine key" })

          return
        }

        const state = await awaitState()

        if (!state.ok) {
          json(response, 422, { error: state.error })

          return
        }

        const location = state.project.locate(key)
        const text = location && state.sources.get(location.file)

        if (!location || text === undefined) {
          json(response, 404, { error: "Unknown machine" })

          return
        }

        json(response, 200, {
          file: location.file,
          text,
          line: location.line,
        })

        return
      }

      const machine = /^\/api\/machines\/([^/]+)$/.exec(pathname)

      if (machine && request.method === "GET") {
        let key: string

        try {
          key = decodeURIComponent(machine[1]!)
        } catch {
          json(response, 400, { error: "Invalid machine key" })

          return
        }

        const state = await awaitState()

        if (!state.ok) {
          json(response, 422, { error: state.error })

          return
        }

        const entry = state.project.catalog.machines.find(
          (item) => item.key === key,
        )

        if (!entry) json(response, 404, { error: "Unknown machine" })
        else if (entry.error)
          json(response, 422, { error: entry.error.message })
        else json(response, 200, await state.project.machine(entry.key))

        return
      }

      if (pathname === "/api/events" && request.method === "GET") {
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        })
        response.write(": connected\n\n")
        clients.add(response)
        const heartbeat = setInterval(
          () => response.write(": heartbeat\n\n"),
          20_000,
        )

        response.on("close", () => {
          clearInterval(heartbeat)
          clients.delete(response)
        })

        return
      }

      if (pathname === "/api/rescan" && request.method === "POST") {
        await rescanFor([])
        const state = await awaitState()

        if (state.ok) response.writeHead(204).end()
        else json(response, 422, { error: state.error })

        return
      }

      if (pathname === "/api/open" && request.method === "POST") {
        let body: unknown

        try {
          body = JSON.parse(await readBody(request))
        } catch {
          json(response, 400, { error: "Invalid JSON body" })

          return
        }

        if (
          !body ||
          typeof body !== "object" ||
          Array.isArray(body) ||
          !("key" in body) ||
          typeof body.key !== "string"
        ) {
          json(response, 400, { error: "Expected a machine key" })

          return
        }

        const state = await awaitState()

        if (!state.ok) {
          json(response, 422, { error: state.error })

          return
        }

        const location = state.project.locate(body.key)

        if (!location) {
          json(response, 404, { error: "Unknown machine" })

          return
        }

        if (state.editor) {
          const [command, ...template] = state.editor
          const args = template.map((part) =>
            part
              .replaceAll("{file}", resolve(cwd, location.file))
              .replaceAll("{line}", String(location.line)),
          )

          try {
            await launchDetached(spawnProcess, command!, args, cwd)
          } catch (error) {
            json(response, 502, {
              error: `Could not run the editor command "${command}": ${errorMessage(error)}. Check "editor" in statecharts.config.json.`,
            })

            return
          }

          response.writeHead(204).end()
        } else {
          const file = resolve(cwd, location.file)

          json(response, 200, {
            href: `vscode://file/${encodeURI(file)}:${location.line}`,
          })
        }

        return
      }

      if (pathname.startsWith("/api/")) {
        json(response, 404, { error: "Not found" })

        return
      }

      let assetPath: string

      try {
        assetPath = decodeURIComponent(pathname)
      } catch {
        response.writeHead(400).end()

        return
      }

      const candidate = resolve(appDir, `.${assetPath}`)

      if (candidate !== appDir && !candidate.startsWith(`${appDir}${sep}`)) {
        response.writeHead(403).end()

        return
      }

      let file = candidate

      try {
        const stat = await lstat(file)

        if (stat.isSymbolicLink() || !stat.isFile())
          throw new Error("not a file")
      } catch {
        file = join(appDir, "index.html")
      }

      try {
        const content = await readFile(file)

        response
          .writeHead(200, {
            "content-type":
              mimeTypes[extname(file)] ?? "application/octet-stream",
          })
          .end(content)
      } catch {
        response.writeHead(404).end()
      }
    } catch (error) {
      options.log?.(`Explorer request failed: ${errorMessage(error)}`)

      if (!response.destroyed && !response.headersSent)
        json(response, 500, { error: errorMessage(error) })
      else if (
        !response.destroyed &&
        !response.writableEnded &&
        response.getHeader("content-type") !== "text/event-stream"
      )
        response.end()
    }
  })

  server.listen(options.port ?? 0, "127.0.0.1")
  await new Promise<void>((resolveListen, reject) => {
    server.once("listening", resolveListen)
    server.once("error", reject)
  })
  const address = server.address()

  if (!address || typeof address === "string")
    throw new Error("Explorer server did not bind a TCP address")
  const url = `http://127.0.0.1:${address.port}`

  serving = true
  syncWatchers()

  return {
    url,
    async rescan() {
      await rescanFor([])
    },
    async close() {
      closed = true

      for (const handle of watchers.values()) handle.handle.close()
      watchers.clear()

      for (const client of clients) client.end()
      await new Promise<void>((resolveClose, reject) =>
        server.close((error) => (error ? reject(error) : resolveClose())),
      )
    },
  }
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []

  for await (const chunk of request) chunks.push(Buffer.from(chunk))

  return Buffer.concat(chunks).toString("utf8")
}
