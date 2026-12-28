/// <reference types="node" />
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, describe, expect, it } from "vitest"

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
const tsc = join(
  dirname(createRequire(import.meta.url).resolve("typescript/package.json")),
  "bin/tsc",
)
const workspace = mkdtempSync(join(tmpdir(), "relayweave-type-performance-"))

afterAll(() => rmSync(workspace, { recursive: true, force: true }))

/** One state per name, each handling `events` events, every handler in object form. */
function objectFormMachine(states: number): string {
  const lines = [
    `import { event, setup } from "@relayweave/statecharts"`,
    `export const machine = setup<{ context: { count: number } }>()({`,
    `  events: { GO: event() },`,
    `}).createMachine({`,
    `  context: { count: 0 },`,
    `  initial: "s0",`,
    `  states: {`,
  ]

  for (let state = 0; state < states; state += 1)
    lines.push(
      `    s${state}: { on: { GO: { target: "s${(state + 1) % states}" } } },`,
    )

  lines.push("  },", "})")

  return lines.join("\n")
}

/** Many states with many events, guards, named actions and `assign` callbacks each. */
function heavyMachine(states: number, events: number): string {
  const lines = [
    `import { assign, createActor, payload, setup } from "@relayweave/statecharts"`,
    `export const machine = setup<{ context: { count: number } }>()({`,
    `  events: {`,
  ]

  for (let event = 0; event < events; event += 1)
    lines.push(`    E${event}: payload<{ v${event}: number }>(),`)

  lines.push(
    `  },`,
    `}).extend({`,
    `  actions: { a0: () => {}, a1: () => {}, a2: () => {}, a3: () => {} },`,
    `  guards: { g0: () => true, g1: () => true, g2: () => true },`,
    `  delays: { wait: 100 },`,
    `}).createMachine({`,
    `  context: { count: 0 },`,
    `  initial: "s0",`,
    `  states: {`,
  )

  for (let state = 0; state < states; state += 1) {
    lines.push(
      `    s${state}: { entry: "a0", after: { wait: "s${(state + 1) % states}" }, on: {`,
    )

    for (let event = 0; event < events; event += 1) {
      const at = (offset: number) => `s${(state + event + offset) % states}`

      lines.push(
        `      E${event}: [`,
        `        { guard: "g0", target: "${at(1)}", actions: ["a1", assign(({ event }) => ({ count: event.v${event} }))] },`,
        `        { guard: "g1", target: "${at(2)}", actions: "a2" },`,
        `        { guard: "g2", target: "${at(3)}", actions: assign(({ context }) => ({ count: context.count + 1 })) },`,
        `        { target: "${at(4)}", actions: ["a3"] },`,
        `      ],`,
      )
    }

    lines.push("    } },")
  }

  lines.push(
    "  },",
    "})",
    `createActor(machine).start().send({ type: "E0", v0: 1 })`,
  )

  return lines.join("\n")
}

/** Every state handles every declared payload event with an object-form, assigning transition. */
function denseMachine(states: number, events: number): string {
  const lines = [
    `import { assign, payload, setup } from "@relayweave/statecharts"`,
    `export const machine = setup<{ context: { count: number } }>()({`,
    `  events: {`,
  ]

  for (let event = 0; event < events; event += 1)
    lines.push(`    E${event}: payload<{ value: number }>(),`)

  lines.push(
    `  },`,
    `}).createMachine({`,
    `  context: { count: 0 },`,
    `  initial: "s0",`,
    `  states: {`,
  )

  for (let state = 0; state < states; state += 1) {
    lines.push(`    s${state}: { on: {`)

    for (let event = 0; event < events; event += 1)
      lines.push(
        `      E${event}: { target: "s${(state + 1) % states}", actions: assign(({ context, event }) => ({ count: context.count + event.value })) },`,
      )

    lines.push("    } },")
  }

  lines.push("  },", "})")

  return lines.join("\n")
}

/** Type-checks `source` against this package's sources and returns the compiler's report. */
function typecheck(name: string, source: string) {
  const directory = join(workspace, name)

  mkdirSync(directory)
  writeFileSync(join(directory, "machine.ts"), source)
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
        paths: {
          "@relayweave/statecharts": [join(packageRoot, "src/index.ts")],
        },
      },
      files: ["machine.ts"],
    }),
  )

  const result = spawnSync(
    process.execPath,
    [tsc, "-p", directory, "--extendedDiagnostics"],
    { encoding: "utf8" },
  )
  const output = `${result.stdout}${result.stderr}`
  const instantiations = /Instantiations:\s+(\d+)/.exec(output)?.[1]

  return {
    diagnostics: output.split("\n").filter((line) => line.includes("error TS")),
    instantiations: Number(instantiations),
  }
}

// Instantiation counts are deterministic for a compiler version, unlike wall time. The
// budgets sit well above today's counts and far below what the quadratic target
// scoping produced (about 2.0M and 3.2M with the compiler these budgets were set on),
// so they fail on a regression in how the checker scales, not on compiler churn.
describe("type-checking cost of large machines", () => {
  it("scales linearly with the number of object-form transitions", () => {
    const { diagnostics, instantiations } = typecheck(
      "object-form",
      objectFormMachine(200),
    )

    expect(diagnostics).toEqual([])
    expect(instantiations).toBeLessThan(450_000)
  }, 120_000)

  it("checks many states with many guarded, assigning transitions", () => {
    const { diagnostics, instantiations } = typecheck(
      "heavy",
      heavyMachine(12, 30),
    )

    expect(diagnostics).toEqual([])
    expect(instantiations).toBeLessThan(1_600_000)
  }, 120_000)

  // Each state used to get its own generic copy of every transition type while the state
  // tree was inferred, and each event of a declared union carried every other event, so
  // this machine cost about 2.7M instantiations.
  it("does not multiply states by declared events", () => {
    const { diagnostics, instantiations } = typecheck(
      "dense",
      denseMachine(40, 40),
    )

    expect(diagnostics).toEqual([])
    expect(instantiations).toBeLessThan(1_200_000)
  }, 120_000)
})
