import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { createActor } from "@relayweave/statecharts"
import { afterEach, expect, test, vi } from "vitest"
import { shownOutput } from "./page-output"
import { reviewMachine } from "./quickstart/review"

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
})

test("the guard keeps an untitled draft out of review", () => {
  const actor = createActor(reviewMachine).start()

  actor.send({ type: "SUBMIT" })
  expect(actor.getSnapshot().value).toBe("drafting")
  expect(actor.getSnapshot().can({ type: "SUBMIT" })).toBe(false)

  actor.send({ type: "EDIT", title: "Statecharts 101" })
  expect(actor.getSnapshot().can({ type: "SUBMIT" })).toBe(true)
  actor.stop()
})

test("run.ts prints one settled snapshot per publishing event, then the outcome, as the page shows", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {})

  await import("./quickstart/run")

  const printed = log.mock.calls.map((args) => args.join(" "))

  expect(printed).toEqual([
    "drafting", // start
    // SUBMIT is rejected by the guard: nothing changed, nothing published
    "drafting", // EDIT
    "inReview", // SUBMIT
    "published", // APPROVE
    "true done",
  ])
  expect(shownOutput("quickstart", "run.ts")).toEqual(printed)
})

test("an action that throws stops the actor, keeps the thrown value and is reported to the host", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {})
  const report = vi.spyOn(console, "error").mockImplementation(() => {})

  await import("./quickstart/stopped")

  const printed = log.mock.calls.map((args) => args.join(" "))

  expect(printed).toEqual(["error", "amount must not be negative"])
  expect(shownOutput("quickstart", "wallet.ts")).toEqual(printed)
  expect(report).toHaveBeenCalledTimes(1)

  const reported = report.mock.calls[0]?.[0]

  expect(reported).toBeInstanceOf(Error)
  expect(
    readFileSync(
      join(
        import.meta.dirname,
        "../../content/docs/getting-started/quickstart.mdx",
      ),
      "utf8",
    ),
  ).toContain(`UnhandledActorError: ${(reported as Error).message}\n`)
})

test("rejecting returns the draft for edits and keeps its title", () => {
  const actor = createActor(reviewMachine).start()

  actor.send({ type: "EDIT", title: "Draft" })
  actor.send({ type: "SUBMIT" })
  actor.send({ type: "REJECT" })

  expect(actor.getSnapshot().value).toBe("drafting")
  expect(actor.getSnapshot().context.title).toBe("Draft")
  actor.stop()
})

test("creating an actor computes the initial snapshot; subscribers hear it at start", () => {
  const actor = createActor(reviewMachine)
  const seen: string[] = []

  actor.subscribe((snapshot) => seen.push(String(snapshot.value)))
  expect(actor.getSnapshot().value).toBe("drafting")
  expect(seen).toEqual([])
  actor.start()
  expect(seen).toEqual(["drafting"])
  actor.stop()
})

const quickstartFile = (name: string) =>
  readFileSync(join(import.meta.dirname, "quickstart", name), "utf8").trimEnd()

test("the core package README opens with the tested quickstart files and their output", () => {
  const readme = readFileSync(
    join(import.meta.dirname, "../../../../packages/statecharts/README.md"),
    "utf8",
  )

  expect(readme).toContain(`\`\`\`ts\n${quickstartFile("review.ts")}\n\`\`\``)
  expect(readme).toContain(`\`\`\`ts\n${quickstartFile("run.ts")}\n\`\`\``)
  expect(readme).toContain(
    `\`\`\`text\n${shownOutput("quickstart", "run.ts").join("\n")}\n\`\`\``,
  )
})

test("a mistyped target fails type checking with a message that starts with the valid states", () => {
  const tsc = join(
    dirname(createRequire(import.meta.url).resolve("typescript/package.json")),
    "bin/tsc",
  )
  const result = spawnSync(
    process.execPath,
    [
      tsc,
      "-p",
      join(import.meta.dirname, "quickstart/typo.tsconfig.json"),
      "--pretty",
      "false",
    ],
    { encoding: "utf8" },
  )
  const page = readFileSync(
    join(
      import.meta.dirname,
      "../../content/docs/getting-started/quickstart.mdx",
    ),
    "utf8",
  )
  const shown = /title="tsc output"\n\s*(typo\.ts.*)…\n/.exec(page)?.[1]

  expect(result.status).not.toBe(0)
  expect(shown).toBeDefined()
  expect(result.stdout).toContain(shown)
})
