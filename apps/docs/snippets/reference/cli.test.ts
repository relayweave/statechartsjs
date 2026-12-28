import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { runCli } from "@relayweave/statecharts-cli"
import { expect, test } from "vitest"

async function run(args: string[], cwd?: string) {
  const out: string[] = []
  const err: string[] = []
  const code = await runCli(args, {
    ...(cwd === undefined ? {} : { cwd }),
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
  })

  return { code, out: out.join(""), err: err.join("") }
}

test("usage errors exit with 2 and print to stderr", async () => {
  const empty = await mkdtemp(join(tmpdir(), "statecharts-cli-"))

  expect(await run([], empty)).toMatchObject({
    code: 2,
    out: "",
    err: expect.stringContaining("Usage: statecharts <command> [options]"),
  })
  expect(await run(["check", "--nope"], empty)).toMatchObject({
    code: 2,
    err: "Unknown option: --nope\nRun `statecharts check --help` for usage.\n",
  })
  expect(await run(["check", "--out"], empty)).toMatchObject({
    code: 2,
    err: "--out requires a file path\nRun `statecharts check --help` for usage.\n",
  })
  expect(await run(["check"], empty)).toMatchObject({
    code: 2,
    err: "No .check.ts files found.\n",
  })
  expect(await run(["visualize", "--port", "70000"], empty)).toMatchObject({
    code: 2,
    err: "--port must be an integer from 0 to 65535\n",
  })
  expect(await run(["visualize", "--bogus"], empty)).toMatchObject({
    code: 2,
    err: "Unknown visualize option: --bogus\nRun `statecharts visualize --help` for usage.\n",
  })
  expect(await run(["visualize", "--root"], empty)).toMatchObject({
    code: 2,
    err: "--root requires a directory\nRun `statecharts visualize --help` for usage.\n",
  })
})

test("help and version exit with 0, and a missing path is named", async () => {
  const dir = await mkdtemp(join(tmpdir(), "statecharts-cli-"))
  const manifest = JSON.parse(
    await readFile(
      fileURLToPath(
        new URL(
          "../../../../packages/statecharts-cli/package.json",
          import.meta.url,
        ),
      ),
      "utf8",
    ),
  ) as { version: string }

  expect(await run(["--version"], dir)).toEqual({
    code: 0,
    out: `${manifest.version}\n`,
    err: "",
  })

  for (const args of [
    ["--help"],
    ["help"],
    ["check", "-h"],
    ["visualize", "--help"],
  ]) {
    const help = await run(args, dir)

    expect(help).toMatchObject({ code: 0, err: "" })
    expect(help.out).toContain("Usage: statecharts")
  }

  expect((await run(["visualize", "--help"], dir)).out).toContain(
    "statecharts.config.json",
  )
  expect(await run(["check", "src/nope"], dir)).toMatchObject({
    code: 2,
    err: "Discovery failed: No such file or directory: src/nope\n",
  })
  const report = join(dir, "report.json")

  expect(
    await run(["check", `--out=${report}`], fixture("bounded")),
  ).toMatchObject({ code: 0 })
  expect(JSON.parse(await readFile(report, "utf8")).version).toBe(1)
})

test("discovery ignores excluded directories and rejects non-check files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "statecharts-cli-"))

  await mkdir(join(dir, "node_modules"), { recursive: true })
  await writeFile(join(dir, "node_modules", "a.check.ts"), "export default 1")
  await writeFile(join(dir, "notes.ts"), "export {}")

  expect(await run(["check"], dir)).toMatchObject({
    code: 2,
    err: "No .check.ts files found.\n",
  })
  expect(await run(["check", "notes.ts"], dir)).toMatchObject({
    code: 2,
    err: "Discovery failed: Expected a .check.ts file or directory: notes.ts\n",
  })
})

test("a check file with a bad default export is an operational error", async () => {
  const dir = await mkdtemp(join(tmpdir(), "statecharts-cli-"))

  await writeFile(join(dir, "bad.check.ts"), "export default 1\n")
  const result = await run(["check"], dir)

  expect(result.code).toBe(2)
  expect(result.err).toContain(
    "default export must be a CheckDefinition or non-empty array of CheckDefinitions",
  )
})

const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))

test("exit codes: 0 bounded, 1 violated, 2 incomplete", async () => {
  const bounded = await run(["check"], fixture("bounded"))

  expect(bounded.code).toBe(0)
  expect(bounded.out).toContain(
    "NO VIOLATION WITHIN BOUNDS: toggle stays active",
  )

  const violated = await run(["check"], fixture("violated"))

  expect(violated.code).toBe(1)
  expect(violated.out).toContain("VIOLATED: never on")

  const incomplete = await run(["check"], fixture("incomplete"))

  expect(incomplete.code).toBe(2)
  expect(incomplete.out).toContain("INCOMPLETE: tiny budget")
})

test("--json prints a versioned envelope and --out writes the same file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "statecharts-cli-"))
  const file = join(dir, "report.json")
  const result = await run(
    ["check", "--json", "--out", file],
    fixture("bounded"),
  )
  const envelope = JSON.parse(result.out) as {
    version: number
    reports: { name: string; status: string }[]
  }

  expect(result.code).toBe(0)
  expect(envelope.version).toBe(1)
  expect(
    envelope.reports.map((report) => [report.name, report.status]),
  ).toEqual([["toggle stays active", "bounded"]])
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual(envelope)
})

test("explicit paths select files or directories", async () => {
  const result = await run(
    ["check", "bounded/ok.check.ts", "violated"],
    fixture(""),
  )

  expect(result.code).toBe(1)
  expect(result.out).toContain(
    "NO VIOLATION WITHIN BOUNDS: toggle stays active",
  )
  expect(result.out).toContain("VIOLATED: never on")
})
