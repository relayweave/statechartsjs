import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, expect, test, vi } from "vitest"
import { shownOutput } from "./page-output"

afterEach(() => {
  vi.restoreAllMocks()
})

test("verify.ts prints the state after one toggle, as the page shows", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {})

  await import("./installation/verify")

  const printed = log.mock.calls.map((args) => args.join(" "))

  expect(printed).toEqual(["on"])
  expect(shownOutput("installation", "verify.ts")).toEqual(printed)
})

interface SupportMatrix {
  node: { runtime: number; cli: number }
  react: { minimum: string }
  queryCore: { minimum: string }
  typescript: { minimum: string }
}

interface Manifest {
  engines?: { node?: string }
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
  devDependencies?: Record<string, string>
}

const repository = join(import.meta.dirname, "../../../..")

function readRepository(path: string): string {
  return readFileSync(join(repository, path), "utf8")
}

function manifest(path: string): Manifest {
  return JSON.parse(readRepository(path))
}

/** Rows of the first markdown table after `heading`, as trimmed plain cells. */
function supportRows(source: string, heading: RegExp): string[][] {
  const lines = source.slice(source.search(heading)).split("\n")
  const start = lines.findIndex((line) => line.startsWith("|"))
  const table = lines.slice(start)
  const end = table.findIndex((line) => !line.startsWith("|"))

  return table.slice(2, end).map((line) =>
    line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.replaceAll("`", "").trim()),
  )
}

const supportMatrix: SupportMatrix = JSON.parse(
  readRepository("tooling/verify-artifacts/support-matrix.json"),
)
const minorOf = (version: string): string =>
  version.split(".").slice(0, 2).join(".")
const expectedRows = [
  [
    "Node.js: core, React, Query and explorer",
    String(supportMatrix.node.runtime),
    `${supportMatrix.node.runtime} and ${supportMatrix.node.cli}`,
  ],
  [
    "Node.js: CLI",
    String(supportMatrix.node.cli),
    String(supportMatrix.node.cli),
  ],
  [
    "TypeScript",
    minorOf(supportMatrix.typescript.minimum),
    `${supportMatrix.typescript.minimum} and 7`,
  ],
  [
    "react: @relayweave/statecharts-react",
    minorOf(supportMatrix.react.minimum),
    `${supportMatrix.react.minimum} and 19`,
  ],
  ["react and react-dom: explorer", "19.0", "19"],
  [
    "@tanstack/query-core: @relayweave/statecharts-query",
    minorOf(supportMatrix.queryCore.minimum),
    `${supportMatrix.queryCore.minimum} and a recent 5.x`,
  ],
]

test("the installation page and README publish the tested support matrix", () => {
  const page = readFileSync(
    join(
      import.meta.dirname,
      "../../content/docs/getting-started/installation.mdx",
    ),
    "utf8",
  )

  expect(supportRows(page, /^## Supported versions$/m)).toEqual(expectedRows)
  expect(
    supportRows(readRepository("README.md"), /^### Supported versions$/m),
  ).toEqual(expectedRows)
})

test("package manifests declare the engines and bounded peers the matrix lists", () => {
  const nodeFloor = (name: string): string | undefined =>
    manifest(`packages/${name}/package.json`).engines?.node

  for (const name of [
    "statecharts",
    "statecharts-react",
    "statecharts-query",
    "statecharts-explorer",
  ]) {
    expect(nodeFloor(name)).toBe(`>=${supportMatrix.node.runtime}`)
  }

  expect(nodeFloor("statecharts-cli")).toBe(`>=${supportMatrix.node.cli}`)
  expect(
    manifest("packages/statecharts-react/package.json").peerDependencies,
  ).toEqual({ react: "^18.0.0 || ^19.0.0" })
  const explorer = manifest("packages/statecharts-explorer/package.json")

  expect(explorer.peerDependencies).toEqual({
    "@fontsource-variable/geist": "^5.3.0",
    "@fontsource-variable/geist-mono": "^5.3.0",
    "@xyflow/react": "^13.0.3",
    elkjs: "^0.12.2",
    "lucide-react": "^1.84.0",
    react: "^19.0.0",
    "react-dom": "^19.0.0",
  })
  expect(Object.keys(explorer.peerDependenciesMeta ?? {}).toSorted()).toEqual(
    Object.keys(explorer.peerDependencies ?? {}).toSorted(),
  )
  expect(
    Object.values(explorer.peerDependenciesMeta ?? {}).every(
      (peer) => peer.optional,
    ),
  ).toBe(true)
  expect(
    manifest("packages/statecharts-query/package.json").peerDependencies,
  ).toEqual({ "@tanstack/query-core": `^${supportMatrix.queryCore.minimum}` })
  expect(manifest("package.json").devDependencies?.typescript).toMatch(/^\^7\./)
})

test("CI exercises the minimums the matrix publishes", () => {
  const ci = readRepository(".github/workflows/ci.yml")
  const artifacts = readRepository(".github/workflows/verify-artifacts.yml")
  const release = readRepository(".github/workflows/release.yml")

  expect(ci).toContain(`node-version: ${supportMatrix.node.runtime}`)
  expect(ci).toContain("uses: ./.github/workflows/verify-artifacts.yml")
  expect(artifacts).toContain(`node-version: ${supportMatrix.node.runtime}`)
  expect(artifacts).toContain(`node-version: ${supportMatrix.node.cli}`)
  expect(artifacts).toContain("script: verify:artifacts:minimum")
  expect(release).toContain("uses: ./.github/workflows/verify-artifacts.yml")
  expect(release).toContain("needs: [release-please, verify]")
})

test("the main-branch ruleset requires checks that CI actually reports", () => {
  const ruleset = JSON.parse(
    readRepository(".github/rulesets/main.json"),
  ) as Ruleset
  const required = ruleset.rules
    .flatMap((rule) => rule.parameters?.required_status_checks ?? [])
    .map((check) => check.context)

  // A job's check is its `name:`; a job calling a reusable workflow reports
  // "<caller name> / <callee job name>" per matrix entry.
  const jobNames = (path: string) =>
    [...readRepository(path).matchAll(/^ {4}name: (.+)$/gm)].map(
      (match) => match[1],
    )
  const matrixNames = [
    ...readRepository(".github/workflows/verify-artifacts.yml").matchAll(
      /^ {10}- name: (.+)$/gm,
    ),
  ].map((match) => match[1])
  const reported = [
    ...jobNames(".github/workflows/ci.yml"),
    ...jobNames(".github/workflows/commitlint.yml"),
    ...matrixNames.map((name) => `Packed artifacts / ${name}`),
  ]

  expect(matrixNames).toHaveLength(2)
  expect(reported).toEqual(expect.arrayContaining(required))
  expect(required).toEqual(
    expect.arrayContaining([
      "Validate",
      "Validate commit messages",
      "Tests on Node 22",
    ]),
  )
  expect(required).toEqual(
    expect.arrayContaining(
      matrixNames.map((name) => `Packed artifacts / ${name}`),
    ),
  )
})

interface Ruleset {
  rules: { parameters?: { required_status_checks?: { context: string }[] } }[]
}
