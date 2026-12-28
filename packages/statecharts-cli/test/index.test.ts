import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { runCli } from "../src/index.js"

const roots: string[] = []

async function tempDir() {
  const root = await mkdtemp(join(tmpdir(), "statecharts-cli-"))

  roots.push(root)
  await writeFile(join(root, "package.json"), '{"type":"module"}')

  return root
}

afterEach(async () =>
  Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  ),
)

const core = new URL("../../statecharts/dist/index.js", import.meta.url).href
const verification = new URL(
  "../../statecharts/dist/verification.js",
  import.meta.url,
).href
const definition = (
  status: "bounded" | "violated" | "incomplete",
  name: string = status,
) => `
import {setup,assign} from ${JSON.stringify(core)}
import {defineCheck} from ${JSON.stringify(verification)}
const machine=setup({}).createMachine({
  context:{count:0},on:{NEXT:{actions:assign(({context})=>({count:context.count+1}))}},
})
export default defineCheck(machine,{
  name:${JSON.stringify(name)},events:[{type:'NEXT'}],
  invariants:{'Counter stays below the limit':snapshot=>snapshot.context.count<${status === "violated" ? 1 : 10}},
  bounds:{depth:2,executions:${status === "incomplete" ? 1 : 10}},
})
`

async function run(root: string, args: string[]) {
  let stdout = ""
  let stderr = ""
  const code = await runCli(args, {
    cwd: root,
    stdout: (text) => {
      stdout += text
    },
    stderr: (text) => {
      stderr += text
    },
  })

  return { code, stdout, stderr }
}

describe("statecharts check", () => {
  it("checks real machines in deterministic file order, excludes unrelated code and exports importable reports", async () => {
    const root = await tempDir()

    await mkdir(join(root, "nested"))
    await mkdir(join(root, "node_modules", "ignored"), { recursive: true })
    await writeFile(
      join(root, "unrelated.ts"),
      `throw new Error("must not load")`,
    )
    await writeFile(join(root, "z.check.ts"), definition("bounded", "last"))
    await writeFile(
      join(root, "nested", "a.check.ts"),
      definition("bounded", "first"),
    )
    await writeFile(
      join(root, "node_modules", "ignored", "bad.check.ts"),
      `throw new Error("excluded")`,
    )
    const result = await run(root, ["check", "--out", "report.json", "--json"])

    expect(result.stderr).toBe("")
    expect(result.code).toBe(0)
    const envelope = JSON.parse(
      await readFile(join(root, "report.json"), "utf8"),
    )

    expect(envelope.reports.map((item: { name: string }) => item.name)).toEqual(
      ["first", "last"],
    )
    expect(envelope.reports[0].scope.events).toEqual([{ type: "NEXT" }])
    expect(JSON.parse(result.stdout).reports).toHaveLength(2)
  })

  it("returns a real shortest counterexample and exit 1 for a broken requirement", async () => {
    const root = await tempDir()

    await writeFile(join(root, "bad.check.ts"), definition("violated"))
    const result = await run(root, ["check"])

    expect(result.code).toBe(1)
    expect(result.stdout).toContain("Counter stays below the limit")
    expect(result.stdout).toContain('{"type":"NEXT"}')
    expect(result.stdout).toContain('context: {"count":1}')
  })

  it("returns 2 for no cases, invalid definitions, malformed reports and load errors", async () => {
    const empty = await tempDir()

    expect((await run(empty, ["check"])).code).toBe(2)
    const invalid = await tempDir()

    await writeFile(join(invalid, "invalid.check.ts"), "export default {}")
    expect((await run(invalid, ["check"])).code).toBe(2)
    const malformed = await tempDir()

    await writeFile(
      join(malformed, "invalid.check.ts"),
      "export default {kind:'relayweave.check.v1',name:'bad',run:async()=>({status:'bounded'})}",
    )
    expect((await run(malformed, ["check", "--json"])).code).toBe(2)
    const broken = await tempDir()

    await writeFile(
      join(broken, "broken.check.ts"),
      "throw new Error('load failed')",
    )
    const result = await run(broken, ["check"])

    expect(result.code).toBe(2)
    expect(result.stderr).toContain("load failed")
  })

  it("returns 2 when the real exploration budget cannot cover the requested scope", async () => {
    const root = await tempDir()

    await writeFile(join(root, "incomplete.check.ts"), definition("incomplete"))
    const result = await run(root, ["check", "--json"])

    expect(result.code).toBe(2)
    expect(JSON.parse(result.stdout).reports[0].reason).toContain("budget")
  })

  it("explains a missing path and accepts --out=FILE", async () => {
    const root = await tempDir()

    await writeFile(join(root, "ok.check.ts"), definition("bounded"))
    const missing = await run(root, ["check", "src/nope"])

    expect(missing.code).toBe(2)
    expect(missing.stderr).toBe(
      "Discovery failed: No such file or directory: src/nope\n",
    )
    expect((await run(root, ["check", "--out=out.json"])).code).toBe(0)
    expect(
      JSON.parse(await readFile(join(root, "out.json"), "utf8")).reports,
    ).toHaveLength(1)
    expect((await run(root, ["check", "--out"])).stderr).toContain(
      "--out requires a file path",
    )
  })
})
