import { EventEmitter } from "node:events"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { runCli } from "../src/index.js"
import type { CliIO } from "../src/index.js"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  )
})

async function temporaryProject() {
  const root = await mkdtemp(join(tmpdir(), "statecharts-visualize-"))

  roots.push(root)
  await mkdir(join(root, "src"))
  await writeFile(join(root, "src", "example.machine.ts"), "export {}")

  return root
}

/** A `spawn` stand-in whose child reports `outcome` on the next microtask. */
function fakeOpener(
  outcome: "spawn" | "error",
  started: { command: string; args: readonly string[] }[],
): CliIO["spawn"] {
  return (command, args) => {
    const child = new EventEmitter() as EventEmitter & { unref(): void }

    started.push({ command, args })

    child.unref = () => {}

    queueMicrotask(() =>
      outcome === "spawn"
        ? child.emit("spawn")
        : child.emit(
            "error",
            Object.assign(new Error(`spawn ${command} ENOENT`), {
              code: "ENOENT",
            }),
          ),
    )

    return child
  }
}

const capture = async (args: string[]) => {
  let stdout = ""
  let stderr = ""
  const code = await runCli(args, {
    stdout: (text) => (stdout += text),
    stderr: (text) => (stderr += text),
  })

  return { code, stdout, stderr }
}

describe("statecharts visualize", () => {
  it("returns usage errors for unsupported options and invalid ports", async () => {
    const root = await temporaryProject()
    const output: string[] = []
    const io = { cwd: root, stderr: (text: string) => output.push(text) }

    expect(await runCli(["visualize", "--wat"], io)).toBe(2)
    expect(await runCli(["visualize", "--port", "70000"], io)).toBe(2)
    expect(output.join("")).toContain("Unknown visualize option")
  })

  it("starts without opening a browser and stops through injected IO", async () => {
    const root = await temporaryProject()
    const stdout: string[] = []
    let opened = false
    let closed = false
    const code = await runCli(["visualize", "--no-open", "--no-watch"], {
      cwd: root,
      stdout: (text) => stdout.push(text),
      openBrowser: async () => {
        opened = true
      },
      waitUntilShutdown: async (server) => {
        expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:/)
        await server.close()
        closed = true
      },
    })

    expect(code).toBe(0)
    expect(opened).toBe(false)
    expect(closed).toBe(true)
    expect(stdout.join("")).toContain("http://127.0.0.1:")
  })

  it("refuses to start with an invalid statecharts.config.json", async () => {
    const root = await temporaryProject()
    const stderr: string[] = []

    await writeFile(
      join(root, "statecharts.config.json"),
      JSON.stringify({ unexpected: true }),
    )

    expect(
      await runCli(["visualize", "--no-open", "--no-watch"], {
        cwd: root,
        stderr: (text) => stderr.push(text),
      }),
    ).toBe(2)
    expect(stderr.join("")).toContain(
      "Explorer failed: statecharts.config.json.unexpected: unknown key",
    )
  })

  it("accepts --flag=value and applies the root it names", async () => {
    const root = await temporaryProject()
    const stderr: string[] = []
    const io: CliIO = {
      cwd: root,
      stdout: () => {},
      stderr: (text) => stderr.push(text),
      waitUntilShutdown: (server) => server.close(),
    }

    expect(
      await runCli(
        ["visualize", "--root=src", "--port=0", "--no-open", "--no-watch"],
        io,
      ),
    ).toBe(0)
    expect(await runCli(["visualize", "--root=missing", "--no-open"], io)).toBe(
      2,
    )
    expect(stderr.join("")).toContain(
      "Explorer failed: Explorer scan root does not exist: missing",
    )
    expect(await runCli(["visualize", "--no-open=yes"], io)).toBe(2)
    expect(stderr.join("")).toContain("--no-open does not take a value")
  })

  it("rejects a root that is a file", async () => {
    const root = await temporaryProject()
    const stderr: string[] = []

    expect(
      await runCli(
        ["visualize", "--root", "src/example.machine.ts", "--no-open"],
        {
          cwd: root,
          stderr: (text) => stderr.push(text),
        },
      ),
    ).toBe(2)
    expect(stderr.join("")).toContain(
      "must be a real directory: src/example.machine.ts",
    )
  })

  it("suggests a free port when the requested one is taken", async () => {
    const root = await temporaryProject()
    const stderr: string[] = []
    const occupied = createServer()

    await new Promise<void>((listening) =>
      occupied.listen(0, "127.0.0.1", listening),
    )
    const { port } = occupied.address() as { port: number }

    try {
      expect(
        await runCli(["visualize", "--port", String(port), "--no-open"], {
          cwd: root,
          stderr: (text) => stderr.push(text),
        }),
      ).toBe(2)
    } finally {
      await new Promise((closed) => occupied.close(closed))
    }

    expect(stderr.join("")).toContain(
      `port ${port} is already in use. Pass --port 0`,
    )
  })

  it("keeps serving and says how to proceed when no browser can be opened", async () => {
    const root = await temporaryProject()
    const stdout: string[] = []
    const stderr: string[] = []
    const code = await runCli(["visualize", "--no-watch"], {
      cwd: root,
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
      spawn: fakeOpener("error", []),
      waitUntilShutdown: (server) => server.close(),
    })
    const url = stdout.join("").trim()

    expect(code).toBe(0)
    expect(stderr.join("")).toContain(
      `Could not open a browser; open ${url} yourself (use --no-open to skip)`,
    )
  })

  it("hands the URL to the platform opener", async () => {
    const root = await temporaryProject()
    const stdout: string[] = []
    const started: { command: string; args: readonly string[] }[] = []
    const stderr: string[] = []

    await runCli(["visualize", "--no-watch"], {
      cwd: root,
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
      spawn: fakeOpener("spawn", started),
      waitUntilShutdown: (server) => server.close(),
    })

    expect(stderr).toEqual([])
    expect(started).toHaveLength(1)
    expect(started[0]!.args).toContain(stdout.join("").trim())
  })

  it("prints rescans and watcher problems on stderr", async () => {
    const root = await temporaryProject()
    const stderr: string[] = []

    await runCli(["visualize", "--no-open"], {
      cwd: root,
      stdout: () => {},
      stderr: (text) => stderr.push(text),
      waitUntilShutdown: async (server) => {
        await server.rescan()
        await server.close()
      },
    })

    expect(stderr.join("")).toContain("Explorer rescanned 1 machine")
  })
})

describe("statecharts help and version", () => {
  it("prints per-command help with flags and the config file, exiting 0", async () => {
    for (const args of [
      ["--help"],
      ["-h"],
      ["help"],
      ["visualize", "--help"],
      ["help", "visualize"],
      ["check", "-h"],
    ]) {
      const result = await capture(args)

      expect(result.code).toBe(0)
      expect(result.stderr).toBe("")
    }

    const visualize = await capture(["visualize", "--help"])

    expect(visualize.stdout).toContain("--port N")
    expect(visualize.stdout).toContain("--no-watch")
    expect(visualize.stdout).toContain("statecharts.config.json")
    expect((await capture(["check", "--help"])).stdout).toContain("--out FILE")
  })

  it("prints the package version", async () => {
    const manifest = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version: string }

    expect(await capture(["--version"])).toEqual({
      code: 0,
      stdout: `${manifest.version}\n`,
      stderr: "",
    })
  })

  it("exits 2 with usage for no command and for unknown ones", async () => {
    expect((await capture([])).code).toBe(2)
    expect((await capture([])).stderr).toContain("Usage: statecharts")
    expect((await capture(["nope"])).stderr).toContain("Unknown command: nope")
    expect((await capture(["--nope"])).stderr).toContain(
      "Unknown option: --nope",
    )
  })
})
