import { expect, it } from "vitest"
import { createMachine, fromPromise, setup } from "@relayweave/statecharts"
import { analyzeMachine } from "../src/index.js"

it("derives success, recovery, failure, and cancellation routes from a real machine", () => {
  const request = fromPromise(() => Promise.resolve(null))
  const machine = setup({
    types: {} as {
      events: { type: "SUBMIT" | "SAVE" | "RETRY" | "CANCEL" | "GIVE_UP" }
    },
    actors: { request },
  }).createMachine({
    id: "review",
    initial: "form",
    states: {
      form: { on: { SUBMIT: "reviewing" } },
      reviewing: { on: { SAVE: "saving", CANCEL: "cancelled" } },
      saving: {
        invoke: {
          id: "saveDraft",
          src: "request",
          onDone: "complete",
          onError: "failed",
        },
      },
      failed: { on: { RETRY: "saving", GIVE_UP: "abandoned" } },
      abandoned: { type: "final" },
      cancelled: { type: "final" },
      complete: { type: "final" },
    },
  })
  const analysis = analyzeMachine(machine.getGraph(), {
    disruptionEvents: ["CANCEL"],
    endings: { cancelled: "neutral" },
  })
  const happy = analysis.paths.find((path) => path.name === "Happy path")
  const recovery = analysis.paths.find(
    (path) => path.name === "Recover after saveDraft error",
  )
  const failure = analysis.paths.find(
    (path) => path.name === "Failed after saveDraft error",
  )
  const cancellation = analysis.paths.find(
    (path) => path.name === "Reach cancelled after CANCEL in reviewing",
  )

  expect(analysis.paths.map((path) => path.endingLabel)).toEqual(
    expect.arrayContaining(["complete", "abandoned", "cancelled"]),
  )
  expect(happy?.endingTone).toBe("success")
  expect(happy?.conditions).toContainEqual(
    expect.objectContaining({ kind: "event", text: "SUBMIT" }),
  )
  expect(recovery?.endingTone).toBe("success")
  expect(recovery?.mayRepeat).toBe(true)
  expect(failure?.endingTone).toBe("failure")
  expect(failure?.conditions).toContainEqual(
    expect.objectContaining({
      kind: "service",
      text: "saveDraft rejects",
    }),
  )
  expect(cancellation?.endingTone).toBe("neutral")
  expect(
    analysis.detours.some((detour) => detour.event === "RETRY" && detour.loops),
  ).toBe(true)
  expect(analysis.disruptions.some((item) => item.event === "CANCEL")).toBe(
    true,
  )
})

it("treats a parallel root as one ending with both regions represented", () => {
  const machine = setup({
    types: {} as { events: { type: "RUN_CHECKS" | "RESET" } },
  }).createMachine({
    id: "release",
    type: "parallel",
    states: {
      quality: {
        initial: "idle",
        states: {
          idle: { on: { RUN_CHECKS: "running" } },
          running: { on: { RUN_CHECKS: "passed" } },
          passed: { type: "final" },
        },
      },
      approval: {
        initial: "pending",
        states: {
          pending: { on: { RUN_CHECKS: "approved" } },
          approved: { type: "final" },
        },
      },
    },
    on: {
      RESET: { target: [".quality.idle", ".approval.pending"] },
    },
  })
  const analysis = analyzeMachine(machine.getGraph(), {
    disruptionEvents: ["RESET"],
    endings: {},
  })
  const reset = machine.getGraph().edges.find((edge) => edge.event === "RESET")!

  expect(analysis.endings).toEqual([
    { id: "release", label: "passed + approved", tone: "success" },
  ])
  expect(
    analysis.paths[0]?.route
      .filter((chip) => chip.tone === "final")
      .map((chip) => chip.label),
  ).toEqual(["passed", "approved"])
  expect(
    analysis.paths[0]?.conditions.filter(
      (condition) => condition.text === "RUN_CHECKS",
    ),
  ).toHaveLength(1)
  const resetPath = analysis.paths.find((path) =>
    path.edgeIds.includes(reset.id),
  )

  expect(resetPath?.name).toMatch(/^Recover after RESET in /)
  expect(resetPath?.mayRepeat).toBe(true)
})

it("collapses a long shared route prefix but keeps the step before divergence", () => {
  const request = fromPromise(() => Promise.resolve(null))
  const machine = setup({
    types: {} as { events: { type: "NEXT" | "RETRY" } },
    actors: { request },
  }).createMachine({
    id: "wizard",
    initial: "details",
    states: {
      details: { on: { NEXT: "address" } },
      address: { on: { NEXT: "review" } },
      review: { on: { NEXT: "saving" } },
      saving: {
        invoke: { src: "request", onDone: "complete", onError: "failed" },
      },
      failed: { on: { RETRY: "saving" } },
      complete: { type: "final" },
    },
  })
  const analysis = analyzeMachine(machine.getGraph())
  const routes = Object.fromEntries(
    analysis.paths.map((path) => [
      path.name,
      path.route.map((chip) => chip.label),
    ]),
  )

  expect(routes["Happy path"]).toEqual(["…", "saving", "complete"])
  expect(routes["Recover after request error"]).toEqual([
    "…",
    "saving",
    "failed",
    "saving",
    "complete",
  ])
})

it("searches a generated chain without exhausting the configuration budget", () => {
  const count = 80
  const nodes = [
    {
      id: "chain",
      key: "chain",
      type: "compound",
      initial: "step0",
      tags: [],
      entry: [],
      exit: [],
      invokes: [],
    },
    ...Array.from({ length: count + 1 }, (_, index) => ({
      id: `chain.step${index}`,
      key: `step${index}`,
      parent: "chain",
      type: index === count ? "final" : "atomic",
      tags: [],
      entry: [],
      exit: [],
      invokes: [],
    })),
  ]
  const edges = Array.from({ length: count }, (_, index) => ({
    id: `edge-${index}`,
    source: index === 0 ? "chain.step0" : `chain.step${index}`,
    targets: [`chain.step${index + 1}`],
    event: "NEXT",
    kind: "event" as const,
    order: index,
    forbidden: false,
    actions: [],
    reenter: false,
  }))
  const graph: Parameters<typeof analyzeMachine>[0] = {
    version: 2,
    id: "chain",
    nodes,
    edges,
  }
  const analysis = analyzeMachine(graph)

  expect(analysis.paths).toHaveLength(1)
  expect(analysis.paths[0]?.edgeIds).toHaveLength(count)
  expect(analysis.truncated).toBe(false)
})

it("reports no ending for a parallel root unless every region can finish", () => {
  const unfinishable = createMachine({
    id: "editor",
    type: "parallel",
    states: {
      bold: {
        initial: "off",
        states: { off: { on: { TOGGLE_BOLD: "on" } }, on: {} },
      },
      italic: {
        initial: "off",
        states: { off: { on: { TOGGLE_ITALIC: "on" } }, on: {} },
      },
    },
  })
  const partlyFinal = createMachine({
    id: "half",
    type: "parallel",
    states: {
      work: {
        initial: "running",
        states: {
          running: { on: { DONE: "finished" } },
          finished: { type: "final" },
        },
      },
      watch: { initial: "idle", states: { idle: {} } },
    },
  })

  for (const machine of [unfinishable, partlyFinal]) {
    const analysis = analyzeMachine(machine.getGraph())

    expect(analysis.endings).toEqual([])
    expect(analysis.paths).toEqual([])
    expect(analysis.counts.endings).toBe(0)
  }
})

it("names inline guards instead of repeating the condition kind", () => {
  const machine = setup({
    types: {} as {
      context: { ready: boolean }
      events: { type: "SUBMIT" | "SEND" }
    },
    guards: { isReady: ({ context }) => context.ready },
  }).createMachine({
    id: "form",
    initial: "editing",
    context: { ready: true },
    states: {
      editing: {
        on: {
          SUBMIT: {
            target: "checking",
            guard: ({ context }) => context.ready,
          },
        },
      },
      checking: { on: { SEND: { target: "sent", guard: "isReady" } } },
      sent: { type: "final" },
    },
  })
  const path = analyzeMachine(machine.getGraph()).paths[0]!
  const guards = path.conditions.filter(
    (condition) => condition.kind === "guard",
  )

  expect(guards.map((condition) => condition.text)).toEqual([
    "inline on SUBMIT",
    "isReady",
  ])

  for (const condition of path.conditions)
    expect(condition.text.startsWith(condition.kind)).toBe(false)
})

it("names routes by their ending when several endings are reachable without a disruption", () => {
  const machine = setup({
    types: {} as { events: { type: "PAY" | "CANCEL" } },
  }).createMachine({
    id: "checkout",
    initial: "cart",
    states: {
      cart: { on: { PAY: "paid", CANCEL: "cancelled" } },
      paid: { type: "final" },
      cancelled: { type: "final" },
    },
  })
  const names = analyzeMachine(machine.getGraph()).paths.map(
    (path) => path.name,
  )

  expect(names.toSorted()).toEqual(["Reach cancelled", "Reach paid"])
})
