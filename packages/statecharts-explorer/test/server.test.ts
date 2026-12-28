import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import { EventEmitter } from "node:events"
import { request as httpRequest } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { loadExplorerConfig, startExplorerServer } from "../src/server/index.js"
import type { DetachedSpawn, ExplorerWatchSource } from "../src/server/index.js"

const roots: string[] = []

async function project() {
  const cwd = await mkdtemp(join(tmpdir(), "relayweave-explorer-"))

  roots.push(cwd)
  await mkdir(join(cwd, "src"), { recursive: true })
  await writeFile(join(cwd, "package.json"), '{"type":"module"}')
  await mkdir(join(cwd, "node_modules", "@relayweave"), { recursive: true })
  await symlink(
    fileURLToPath(new URL("../../statecharts", import.meta.url)),
    join(cwd, "node_modules", "@relayweave", "statecharts"),
  )
  await writeFile(join(cwd, "index.html"), "<main>Explorer test</main>")
  const importCounter = join(cwd, "machine-imports.txt")

  await writeFile(
    join(cwd, "src", "ready.machine.ts"),
    `
import { appendFileSync } from "node:fs"
import { setup } from "@relayweave/statecharts"
appendFileSync(${JSON.stringify(importCounter)}, "x")
export const ready = setup({}).createMachine({ id: "ready", initial: "done", states: { done: { type: "final" } } })
`,
  )
  const recordingCounter = join(cwd, "scenario-recordings.txt")

  await writeFile(
    join(cwd, "src", "ready.scenarios.ts"),
    `
import { appendFileSync } from "node:fs"
import { defineScenario } from "@relayweave/statecharts/verification"
import { ready } from "./ready.machine.ts"
const scenario = defineScenario(ready, { name: "Initial state", steps: [] })
export default {
  ...scenario,
  async record() {
    appendFileSync(${JSON.stringify(recordingCounter)}, "x")
    return scenario.record()
  },
}
`,
  )

  return cwd
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((cwd) => rm(cwd, { recursive: true, force: true })),
  )
})

function responseStatusWithHost(url: string, host: string): Promise<number> {
  return new Promise<number>((resolveStatus, reject) => {
    const request = httpRequest(url, { headers: { host } }, (response) => {
      response.resume()
      response.once("end", () => resolveStatus(response.statusCode ?? 0))
    })

    request.once("error", reject)
    request.end()
  })
}

/** A watcher the test drives by hand: `change` delivers a path and awaits the rescan it causes. */
function injectedWatcher() {
  const targets = new Map<
    string,
    {
      readonly recursive: boolean
      readonly onChange: (paths: readonly string[]) => Promise<void>
    }
  >()
  const source: ExplorerWatchSource = ({ directory, recursive }, onChange) => {
    targets.set(directory, { recursive, onChange })

    return { close: () => void targets.delete(directory) }
  }

  return {
    source,
    /** Watched directories inside `cwd` (linked workspace packages are watched too). */
    directories: (cwd: string) =>
      [...targets.keys()]
        .filter((directory) => directory.startsWith(cwd))
        .toSorted(),
    async change(path: string): Promise<void> {
      const covering = [...targets].filter(
        ([directory, { recursive }]) =>
          dirname(path) === directory ||
          (recursive && dirname(path).startsWith(`${directory}${sep}`)),
      )

      expect(covering.length).toBeGreaterThan(0)
      await Promise.all(covering.map(([, { onChange }]) => onChange([path])))
    },
  }
}

const onlyMachine = (id: string) =>
  `import { setup } from "@relayweave/statecharts"\nexport const only = setup({}).createMachine({ id: ${JSON.stringify(id)}, initial: "a", states: { a: {} } })\n`

async function flowProject(cwd: string, eventsFile: string) {
  await mkdir(dirname(eventsFile), { recursive: true })
  await writeFile(eventsFile, 'export const EVENT = "launch"\n')
  await writeFile(
    join(cwd, "src", "flow.machine.ts"),
    `
import { setup } from "@relayweave/statecharts"
import { EVENT } from ${JSON.stringify(relative(join(cwd, "src"), eventsFile).replace(/^(?!\.)/, "./"))}
export const flow = setup({}).createMachine({ id: "flow", initial: "idle", states: { idle: { on: { [EVENT]: "done" } }, done: { type: "final" } } })
`,
  )
}

async function flowMachine(url: string) {
  const catalog = (await (await fetch(`${url}/api/catalog`)).json()) as {
    machines: readonly { key: string; name: string }[]
  }
  const key = catalog.machines.find(({ name }) => name === "flow")!.key

  return (await (await fetch(`${url}/api/machines/${key}`)).json()) as {
    graph: unknown
    analysis: { disruptions: readonly { event: string }[] }
  }
}

describe("Explorer server", () => {
  it("serves a catalog from a loopback listener and protects host and origin boundaries", async () => {
    const cwd = await project()
    const server = await startExplorerServer({ cwd, appDir: cwd, watch: false })

    try {
      const catalog = await fetch(`${server.url}/api/catalog`)

      expect(catalog.status).toBe(200)
      const data = (await catalog.json()) as {
        machines: readonly { name: string }[]
      }

      expect(data.machines.map(({ name }) => name)).toContain("ready")
      expect(catalog.headers.get("content-type")).toContain("application/json")

      const port = new URL(server.url).port
      const wrongHost = await responseStatusWithHost(
        `${server.url}/api/catalog`,
        `example.test:${port}`,
      )

      expect(wrongHost).toBe(421)
      const crossOrigin = await fetch(`${server.url}/api/rescan`, {
        method: "POST",
        headers: {
          origin: "https://outside.test",
          "content-type": "application/json",
        },
        body: "{}",
      })

      expect(crossOrigin.status).toBe(403)
      const opened = await fetch(`${server.url}/api/open`, {
        method: "POST",
        headers: { origin: server.url, "content-type": "application/json" },
        body: JSON.stringify({ key: "../etc/passwd" }),
      })

      expect(opened.status).toBe(404)

      const staticResponse = await fetch(`${server.url}/`)

      expect(await staticResponse.text()).toContain("Explorer test")
      const traversal = await fetch(`${server.url}/%2e%2e%2fpackage.json`)

      expect(traversal.status).toBe(403)
    } finally {
      await server.close()
    }
  })
  it("keeps compile failures in the catalog without hiding valid machines", async () => {
    const cwd = await project()

    await writeFile(
      join(cwd, "src", "broken.machine.ts"),
      "export const fine = 1\n\nexport const = 2\n",
    )
    const server = await startExplorerServer({ cwd, appDir: cwd, watch: false })

    try {
      const response = await fetch(`${server.url}/api/catalog`)
      const catalog = (await response.json()) as {
        machines: readonly {
          name: string
          line: number
          error?: { message: string; line?: number }
        }[]
      }
      const broken = catalog.machines.find(({ name }) => name === "broken")

      expect(
        catalog.machines.find(({ name }) => name === "ready")?.error,
      ).toBeUndefined()
      expect(broken?.error?.message).toBeTruthy()
      expect(broken?.error?.line).toBe(3)
      expect(broken?.line).toBe(3)
    } finally {
      await server.close()
    }
  })

  it("returns analysis and recorded scenarios from the machine endpoint", async () => {
    const cwd = await project()
    const server = await startExplorerServer({ cwd, appDir: cwd, watch: false })

    try {
      const catalog = (await (
        await fetch(`${server.url}/api/catalog`)
      ).json()) as {
        machines: readonly { key: string; scenarioCount: number }[]
      }

      expect(catalog.machines[0]?.scenarioCount).toBe(1)
      const machineUrl = `${server.url}/api/machines/${catalog.machines[0]!.key}`
      const machine = (await (await fetch(machineUrl)).json()) as {
        analysis?: unknown
        scenarios?: readonly { name: string }[]
      }
      const again = await fetch(machineUrl)

      expect(again.status).toBe(200)
      expect(
        (await readFile(join(cwd, "scenario-recordings.txt"), "utf8")).length,
      ).toBe(1)
      expect(machine.analysis).toBeDefined()
      expect(machine.scenarios?.map(({ name }) => name)).toContain(
        "Initial state",
      )
    } finally {
      await server.close()
    }
  })

  it("reports invalid config paths and returns a local editor URL", async () => {
    const cwd = await project()

    await writeFile(
      join(cwd, "statecharts.config.json"),
      JSON.stringify({ unexpected: true }),
    )
    await expect(loadExplorerConfig(cwd)).rejects.toThrow(
      "statecharts.config.json.unexpected",
    )
    await writeFile(join(cwd, "statecharts.config.json"), "{}")

    const server = await startExplorerServer({ cwd, appDir: cwd, watch: false })

    try {
      const catalog = (await (
        await fetch(`${server.url}/api/catalog`)
      ).json()) as { machines: readonly { key: string }[] }
      const response = await fetch(`${server.url}/api/open`, {
        method: "POST",
        headers: { origin: server.url, "content-type": "application/json" },
        body: JSON.stringify({ key: catalog.machines[0]!.key }),
      })

      expect(response.status).toBe(200)
      expect((await response.json()).href).toMatch(/^vscode:\/\/file\//)
    } finally {
      await server.close()
    }
  })
  it("does not rescan for readers and starts fresh module identity only on explicit rescan", async () => {
    const cwd = await project()
    const server = await startExplorerServer({ cwd, appDir: cwd, watch: false })
    const countImports = async () =>
      (await readFile(join(cwd, "machine-imports.txt"), "utf8")).length

    try {
      const catalog = (await (
        await fetch(`${server.url}/api/catalog`)
      ).json()) as { machines: readonly { key: string }[] }

      expect(await countImports()).toBe(1)
      await fetch(`${server.url}/api/machines/${catalog.machines[0]!.key}`)
      await fetch(`${server.url}/api/machines/${catalog.machines[0]!.key}`)
      expect(await countImports()).toBe(1)

      const rescan = await fetch(`${server.url}/api/rescan`, {
        method: "POST",
        headers: { origin: server.url, "content-type": "application/json" },
        body: "{}",
      })

      expect(rescan.status).toBe(204)
      expect(await countImports()).toBe(2)
    } finally {
      await server.close()
    }
  })

  it("returns JSON 500 on handler failure and continues serving requests", async () => {
    const cwd = await project()

    await writeFile(
      join(cwd, "src", "failure.scenarios.ts"),
      `
import { ready } from "./ready.machine.ts"
export default { kind: "relayweave.scenario.v1", name: "Failure", machine: ready, record: async () => { throw new Error("recording failed") } }
`,
    )
    const server = await startExplorerServer({ cwd, appDir: cwd, watch: false })

    try {
      const catalog = (await (
        await fetch(`${server.url}/api/catalog`)
      ).json()) as { machines: readonly { key: string }[] }
      const failed = await fetch(
        `${server.url}/api/machines/${catalog.machines[0]!.key}`,
      )

      expect(failed.status).toBe(500)
      expect(await failed.json()).toEqual({ error: "recording failed" })
      expect((await fetch(`${server.url}/api/catalog`)).status).toBe(200)
    } finally {
      await server.close()
    }
  })

  it("emits changed paths after watch rescans and keeps the catalog current", async () => {
    const cwd = await project()
    const server = await startExplorerServer({ cwd, appDir: cwd, watch: true })
    const events = await fetch(`${server.url}/api/events`)

    const reader = events.body!.getReader()

    try {
      await writeFile(
        join(cwd, "src", "next.machine.ts"),
        `
import { setup } from "@relayweave/statecharts"
export const next = setup({}).createMachine({ id: "next", initial: "done", states: { done: { type: "final" } } })
`,
      )
      let received = ""

      while (!received.includes('"src/next.machine.ts"')) {
        const chunk = await reader.read()

        received += new TextDecoder().decode(chunk.value)
      }

      expect(received).toContain("event: change")
      const catalog = (await (
        await fetch(`${server.url}/api/catalog`)
      ).json()) as { machines: readonly { name: string }[] }

      expect(catalog.machines.map(({ name }) => name)).toContain("next")
    } finally {
      await reader.cancel()
      await server.close()
    }
  })
  it("rescans when an imported helper changes, inside or outside the scan root", async () => {
    const cwd = await project()
    const inside = join(cwd, "src", "events.ts")
    const outside = join(cwd, "shared", "events.ts")
    const watcher = injectedWatcher()

    await flowProject(cwd, outside)
    const server = await startExplorerServer({
      cwd,
      appDir: cwd,
      watcher: watcher.source,
    })
    const imports = async () =>
      (await readFile(join(cwd, "machine-imports.txt"), "utf8")).length

    try {
      expect(watcher.directories(cwd)).toEqual(
        [cwd, join(cwd, "shared"), join(cwd, "src")].toSorted(),
      )
      expect(JSON.stringify((await flowMachine(server.url)).graph)).toContain(
        "launch",
      )

      await writeFile(outside, 'export const EVENT = "ignite"\n')
      await watcher.change(outside)
      const rescanned = JSON.stringify((await flowMachine(server.url)).graph)

      expect(rescanned).toContain("ignite")
      expect(rescanned).not.toContain("launch")
      expect(await imports()).toBe(2)

      await writeFile(join(cwd, "notes.md"), "unrelated")
      await watcher.change(join(cwd, "notes.md"))
      await watcher.change(join(cwd, "src", "node_modules", "dep.ts"))
      expect(await imports()).toBe(2)

      await writeFile(inside, 'export const EVENT = "inside"\n')
      await writeFile(
        join(cwd, "src", "flow.machine.ts"),
        (await readFile(join(cwd, "src", "flow.machine.ts"), "utf8")).replace(
          /from "\.[^"]+"/,
          'from "./events.ts"',
        ),
      )
      await watcher.change(join(cwd, "src", "flow.machine.ts"))
      expect(JSON.stringify((await flowMachine(server.url)).graph)).toContain(
        "inside",
      )
      await writeFile(inside, 'export const EVENT = "edited"\n')
      await watcher.change(inside)
      expect(JSON.stringify((await flowMachine(server.url)).graph)).toContain(
        "edited",
      )
      expect(watcher.directories(cwd)).toEqual(
        [cwd, join(cwd, "src")].toSorted(),
      )
    } finally {
      await server.close()
    }
  })

  it("notifies clients of the files that changed once the rescan finished", async () => {
    const cwd = await project()
    const watcher = injectedWatcher()
    const events = await (async () => {
      await flowProject(cwd, join(cwd, "src", "events.ts"))

      return startExplorerServer({ cwd, appDir: cwd, watcher: watcher.source })
    })()
    const stream = await fetch(`${events.url}/api/events`)
    const reader = stream.body!.getReader()

    try {
      await writeFile(
        join(cwd, "src", "events.ts"),
        'export const EVENT = "x"\n',
      )
      await watcher.change(join(cwd, "src", "events.ts"))
      let received = ""

      while (!received.includes("src/events.ts")) {
        const chunk = await reader.read()

        received += new TextDecoder().decode(chunk.value)
      }

      expect(received).toContain("event: change")
      expect(JSON.stringify((await flowMachine(events.url)).graph)).toContain(
        '"x"',
      )
    } finally {
      await reader.cancel()
      await events.close()
    }
  })

  it("applies config edits without a restart and recovers from invalid ones", async () => {
    const cwd = await project()
    const configPath = join(cwd, "statecharts.config.json")
    const watcher = injectedWatcher()

    await flowProject(cwd, join(cwd, "src", "events.ts"))
    const server = await startExplorerServer({
      cwd,
      appDir: cwd,
      watcher: watcher.source,
    })
    const catalogStatus = async () =>
      fetch(`${server.url}/api/catalog`).then(async (response) => ({
        status: response.status,
        body: (await response.json()) as { error?: string },
      }))

    try {
      expect((await flowMachine(server.url)).analysis.disruptions).toEqual([])

      await writeFile(
        configPath,
        JSON.stringify({ disruptionEvents: ["launch"] }),
      )
      await watcher.change(configPath)
      expect(
        (await flowMachine(server.url)).analysis.disruptions.map(
          ({ event }) => event,
        ),
      ).toEqual(["launch"])

      await writeFile(configPath, JSON.stringify({ unexpected: true }))
      await watcher.change(configPath)
      const invalid = await catalogStatus()

      expect(invalid.status).toBe(422)
      expect(invalid.body.error).toContain("statecharts.config.json.unexpected")
      const catalogKey = "flow"

      expect(
        (await fetch(`${server.url}/api/machines/${catalogKey}`)).status,
      ).toBe(422)
      expect(
        (await fetch(`${server.url}/api/source?machine=${catalogKey}`)).status,
      ).toBe(422)
      expect((await fetch(`${server.url}/api/session`)).status).toBe(200)

      await writeFile(configPath, "{ not json")
      await watcher.change(configPath)
      expect((await catalogStatus()).body.error).toContain(
        "statecharts.config.json",
      )

      await writeFile(configPath, JSON.stringify({ disruptionEvents: [] }))
      await watcher.change(configPath)
      expect((await catalogStatus()).status).toBe(200)
      expect((await flowMachine(server.url)).analysis.disruptions).toEqual([])
    } finally {
      await server.close()
    }
  })

  it("follows a config edit that moves the scan root", async () => {
    const cwd = await project()
    const watcher = injectedWatcher()
    const server = await startExplorerServer({
      cwd,
      appDir: cwd,
      watcher: watcher.source,
    })

    try {
      await mkdir(join(cwd, "lib"))
      await writeFile(
        join(cwd, "lib", "moved.machine.ts"),
        `
import { setup } from "@relayweave/statecharts"
export const moved = setup({}).createMachine({ id: "moved", initial: "done", states: { done: { type: "final" } } })
`,
      )
      await writeFile(
        join(cwd, "statecharts.config.json"),
        JSON.stringify({ root: "lib" }),
      )
      await watcher.change(join(cwd, "statecharts.config.json"))
      const catalog = (await (
        await fetch(`${server.url}/api/catalog`)
      ).json()) as { root: string; machines: readonly { name: string }[] }

      expect(catalog.root).toBe("./lib")
      expect(catalog.machines.map(({ name }) => name)).toEqual(["moved"])
      expect(watcher.directories(cwd)).toEqual(
        [cwd, join(cwd, "lib")].toSorted(),
      )
    } finally {
      await server.close()
    }
  })

  it("serves a catalogue machine's source text, refreshed by rescans", async () => {
    const cwd = await project()
    const server = await startExplorerServer({ cwd, appDir: cwd, watch: false })
    const source = async (query: string) => {
      const response = await fetch(`${server.url}/api/source${query}`)

      return { status: response.status, body: await response.json() }
    }

    try {
      const first = await source("?machine=ready")

      expect(first.status).toBe(200)
      expect(first.body).toEqual({
        file: "src/ready.machine.ts",
        text: await readFile(join(cwd, "src", "ready.machine.ts"), "utf8"),
        line: 5,
      })

      expect((await source("?machine=missing")).status).toBe(404)
      expect((await source("?machine=..%2Fpackage.json")).status).toBe(404)
      expect((await source("?machine=src%2Fready.machine.ts")).status).toBe(404)
      expect((await source("")).status).toBe(400)
      expect(
        await responseStatusWithHost(
          `${server.url}/api/source?machine=ready`,
          "example.test",
        ),
      ).toBe(421)

      await writeFile(
        join(cwd, "src", "ready.machine.ts"),
        (await readFile(join(cwd, "src", "ready.machine.ts"), "utf8")) +
          "// edited\n",
      )
      expect(
        ((await source("?machine=ready")).body as { text: string }).text,
      ).not.toContain("// edited")
      await server.rescan()
      expect(
        ((await source("?machine=ready")).body as { text: string }).text,
      ).toContain("// edited")
    } finally {
      await server.close()
    }
  })

  it("answers an editor command that cannot start with an error the page can show", async () => {
    const cwd = await project()
    const started: { command: string; args: readonly string[] }[] = []
    let failing = true
    const spawn: DetachedSpawn = (command, args) => {
      const child = new EventEmitter() as EventEmitter & { unref(): void }

      started.push({ command, args })

      child.unref = () => {}

      queueMicrotask(() =>
        failing
          ? child.emit("error", new Error(`spawn ${command} ENOENT`))
          : child.emit("spawn"),
      )

      return child
    }

    await writeFile(
      join(cwd, "statecharts.config.json"),
      JSON.stringify({ editor: ["no-such-editor", "{file}:{line}"] }),
    )
    const server = await startExplorerServer({
      cwd,
      appDir: cwd,
      watch: false,
      spawn,
    })

    try {
      const catalog = (await (
        await fetch(`${server.url}/api/catalog`)
      ).json()) as { machines: readonly { key: string }[] }
      const open = () =>
        fetch(`${server.url}/api/open`, {
          method: "POST",
          headers: { origin: server.url, "content-type": "application/json" },
          body: JSON.stringify({ key: catalog.machines[0]!.key }),
        })
      const failed = await open()

      expect(failed.status).toBe(502)
      expect((await failed.json()).error).toContain(
        'Could not run the editor command "no-such-editor": spawn no-such-editor ENOENT',
      )
      failing = false
      expect((await open()).status).toBe(204)
      expect(started.at(-1)?.command).toBe("no-such-editor")
      expect(started.at(-1)?.args[0]).toMatch(/ready\.machine\.ts:\d+$/)
      // The server survived the failed launch.
      expect((await fetch(`${server.url}/api/session`)).status).toBe(200)
    } finally {
      await server.close()
    }
  })

  it("refuses to start for a scan root that does not exist but tolerates one that vanishes", async () => {
    const cwd = await project()

    await expect(
      startExplorerServer({ cwd, root: "srcc", appDir: cwd, watch: false }),
    ).rejects.toThrow("Explorer scan root does not exist: srcc")
    const server = await startExplorerServer({ cwd, appDir: cwd, watch: false })

    try {
      const session = async () =>
        (await (await fetch(`${server.url}/api/session`)).json()) as {
          root?: string
          rootExists?: boolean
        }

      expect(await session()).toMatchObject({ root: "./src", rootExists: true })
      await rm(join(cwd, "src"), { recursive: true })
      await server.rescan()
      expect(await session()).toMatchObject({
        root: "./src",
        rootExists: false,
      })
      expect(
        (await (await fetch(`${server.url}/api/catalog`)).json()).machines,
      ).toEqual([])
    } finally {
      await server.close()
    }
  })

  it("rescans when a configured nested scan root is removed and then restored", async () => {
    const cwd = await project()
    const nested = join(cwd, "nested", "src")
    const machineFile = join(nested, "only.machine.ts")

    await mkdir(nested, { recursive: true })
    await writeFile(machineFile, onlyMachine("first"))
    await writeFile(
      join(cwd, "statecharts.config.json"),
      JSON.stringify({ root: "nested/src" }),
    )
    const watcher = injectedWatcher()
    const server = await startExplorerServer({
      cwd,
      appDir: cwd,
      watcher: watcher.source,
    })
    const names = async () =>
      (
        (await (await fetch(`${server.url}/api/catalog`)).json()) as {
          machines: readonly { name: string }[]
        }
      ).machines.map((machine) => machine.name)
    const session = async () =>
      (await (await fetch(`${server.url}/api/session`)).json()) as {
        rootExists?: boolean
      }

    try {
      expect(watcher.directories(cwd)).toContain(nested)
      await rm(nested, { recursive: true })
      await watcher.change(machineFile)
      expect((await session()).rootExists).toBe(false)
      expect(watcher.directories(cwd)).toContain(join(cwd, "nested"))
      expect(watcher.directories(cwd)).not.toContain(nested)

      await mkdir(nested, { recursive: true })
      await writeFile(machineFile, onlyMachine("restored"))
      await watcher.change(nested)
      expect((await session()).rootExists).toBe(true)
      expect(await names()).toEqual(["restored"])
      expect(watcher.directories(cwd)).toContain(nested)

      await writeFile(machineFile, onlyMachine("saved"))
      await watcher.change(machineFile)
      expect(
        JSON.stringify(
          await (
            await fetch(
              `${server.url}/api/machines/${(await (await fetch(`${server.url}/api/catalog`)).json()).machines[0].key}`,
            )
          ).json(),
        ),
      ).toContain("saved")
    } finally {
      await server.close()
    }
  })

  it("reports a broken config in the session without a stale root, and recovers", async () => {
    const cwd = await project()
    const logs: string[] = []
    const server = await startExplorerServer({
      cwd,
      appDir: cwd,
      watch: false,
      log: (line) => logs.push(line),
    })
    const session = async () =>
      (await (await fetch(`${server.url}/api/session`)).json()) as Record<
        string,
        unknown
      >

    try {
      await writeFile(
        join(cwd, "statecharts.config.json"),
        JSON.stringify({ root: "srcc", extra: 1 }),
      )
      await server.rescan()
      const broken = await session()

      expect(broken).not.toHaveProperty("root")
      expect(broken.error).toEqual({
        kind: "config",
        message: "statecharts.config.json.extra: unknown key",
      })
      expect((await fetch(`${server.url}/api/catalog`)).status).toBe(422)
      await writeFile(join(cwd, "statecharts.config.json"), "{}")
      await server.rescan()
      expect(await session()).toMatchObject({ root: "./src" })
      expect(logs).toEqual([
        "Explorer scan failed: statecharts.config.json.extra: unknown key",
        "Explorer rescanned 1 machine",
      ])
    } finally {
      await server.close()
    }
  })

  it("points a machine that throws at the real throw site and keeps paths project-relative", async () => {
    const cwd = await project()

    await writeFile(
      join(cwd, "src", "env.ts"),
      `export const url = (() => {\n  throw new Error("DATABASE_URL is not set")\n})()\n`,
    )
    await writeFile(
      join(cwd, "src", "thrower.machine.ts"),
      `import { url } from "./env.ts"\nexport const thrower = { url }\n`,
    )
    await writeFile(
      join(cwd, "src", "syntax.machine.ts"),
      `export const broken = {\n`,
    )
    const server = await startExplorerServer({ cwd, appDir: cwd, watch: false })

    try {
      const catalog = (await (
        await fetch(`${server.url}/api/catalog`)
      ).json()) as {
        machines: readonly {
          name: string
          file: string
          error?: { message: string; file?: string; line?: number }
        }[]
      }
      const thrower = catalog.machines.find(({ name }) => name === "thrower")!
      const syntax = catalog.machines.find(({ name }) => name === "syntax")!

      expect(thrower.error).toMatchObject({
        message: "DATABASE_URL is not set",
        file: "src/env.ts",
        line: expect.any(Number),
      })
      expect(syntax.error?.file).toBeUndefined()
      expect(syntax.error?.message).toContain("src/syntax.machine.ts:")
      expect(syntax.error?.message).not.toContain(cwd)
      expect(syntax.error?.line).toBe(2)
    } finally {
      await server.close()
    }
  })
})
