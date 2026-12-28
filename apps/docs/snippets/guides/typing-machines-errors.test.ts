import { spawnSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, expect, test } from "vitest"

const here = dirname(fileURLToPath(import.meta.url))
const docsRoot = join(here, "../..")
const coreTypes = join(docsRoot, "../../packages/statecharts/dist/index.d.ts")
const tsc = join(
  dirname(createRequire(import.meta.url).resolve("typescript/package.json")),
  "bin/tsc",
)
const workspace = mkdtempSync(join(tmpdir(), "relayweave-docs-errors-"))

afterAll(() => rmSync(workspace, { recursive: true, force: true }))

// What the guide's "Read type errors" table quotes. Each fragment must appear in the
// compiler output for the matching mistake in typing-machines-errors.ts and on the page.
const quoted = [
  `Type '"paidd"' is not assignable to type '"cart" | "paid"`,
  `Type '"canPays"' is not assignable to type '"canPay"`,
  `Type '"notfy"' is not assignable to type '"notify"`,
  `Type '"PAYY"' is not assignable to type '"CANCEL" | "PAY"'. Did you mean '"PAY"'?`,
  `UnknownName<"guard", "canPays", "canPay">`,
]

test("the guide quotes the errors the compiler really reports", () => {
  const source = readFileSync(join(here, "typing-machines-errors.ts"), "utf8")
  const directory = join(workspace, "errors")

  mkdirSync(directory)
  // Without the directives every mistake surfaces as a diagnostic.
  writeFileSync(
    join(directory, "errors.ts"),
    source.replace(/\/\/ @ts-expect-error.*/g, ""),
  )
  writeFileSync(
    join(directory, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: [],
        lib: ["ES2023", "DOM"],
        module: "ESNext",
        moduleResolution: "bundler",
        paths: { "@relayweave/statecharts": [coreTypes] },
      },
      files: ["errors.ts"],
    }),
  )

  const report = spawnSync(
    process.execPath,
    [tsc, "-p", directory, "--pretty", "false"],
    {
      encoding: "utf8",
    },
  )
  const output = `${report.stdout}${report.stderr}`
  const page = readFileSync(
    join(docsRoot, "content/docs/guides/typing-machines.mdx"),
    "utf8",
  )

  for (const fragment of quoted) {
    expect(output).toContain(fragment)
    expect(page).toContain(fragment)
  }
}, 60_000)
