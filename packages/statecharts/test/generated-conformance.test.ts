import { describe, expect, it } from "vitest"
import * as engine from "../src/index.js"
import type { CausalEvent } from "../src/index.js"

type TraceEvent =
  | { type: "STEP"; amount: number }
  | { type: "SIDE"; allow: boolean }
  | { type: "CONFLICT" }
  | { type: "LEAVE" }
  | { type: "RETURN" }
  | { type: "REENTER" }
  | { type: "COMPLETE" }
  | { type: "CONTINUE" }
  | { type: "NOOP" }
  | { type: "FINALIZE" }
type TraceContext = {
  marker: number
  steps: number
  score: number
  side: number
  conflicts: number
  fallbacks: number
  resumes: number
  completed: number
}
type TraceArgs = { context: TraceContext; event: CausalEvent<TraceEvent> }
type TraceAction =
  | "step"
  | "side"
  | "conflict"
  | "fallback"
  | "resume"
  | "completed"
type TraceTransition =
  | string
  | {
      target?: string
      actions?: TraceAction
      guard?: "positiveStep" | "allowedSide"
      reenter?: boolean
    }
type GeneratedNode = {
  id?: string
  type?: "parallel" | "final" | "history"
  initial?: string
  history?: "shallow" | "deep"
  states?: Record<string, GeneratedNode>
  meta?: { witness: string }
  entry?: () => void
  exit?: () => void
  on?: Partial<Record<TraceEvent["type"], TraceTransition | undefined>>
  onDone?: TraceTransition
}
const eventPool: readonly TraceEvent[] = [
  { type: "STEP", amount: 0 },
  { type: "STEP", amount: 2 },
  { type: "STEP", amount: 3 },
  { type: "SIDE", allow: false },
  { type: "SIDE", allow: true },
  { type: "CONFLICT" },
  { type: "LEAVE" },
  { type: "RETURN" },
  { type: "REENTER" },
  { type: "COMPLETE" },
  { type: "CONTINUE" },
  { type: "NOOP" },
]

function stepContext({ context, event }: TraceArgs) {
  if (event.type !== "STEP")
    throw new Error("STEP action lost its causal event")

  return { steps: context.steps + 1, score: context.score + event.amount }
}

function random(seed: number): () => number {
  let value = seed >>> 0

  return () => {
    value = (value * 1664525 + 1013904223) >>> 0

    return value
  }
}

function shuffle<T>(items: readonly T[], next: () => number): T[] {
  const result = [...items]

  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = next() % (index + 1)
    const item = result[index]!

    result[index] = result[other]!
    result[other] = item
  }

  return result
}

function leafName(region: number, depth: number, step: number): string {
  return `r${region}d${depth}s${step}`
}

function generatedCase(
  seed: number,
  regions: number,
  depth: number,
  history: "shallow" | "deep",
  lifecycle: string[],
) {
  const next = random(seed)
  const states: Record<string, GeneratedNode> = {}
  const leaf = (region: number, step: number): GeneratedNode => {
    const name = leafName(region, depth, step)

    return {
      id: `generated.r${region}.leaf${step}`,
      meta: { witness: `seed:${seed}:${name}` },
      entry: () => {
        lifecycle.push(`${name}+`)
      },
      exit: () => {
        lifecycle.push(`${name}-`)
      },
      on: {
        STEP: {
          target: leafName(region, depth, step === 0 ? 1 : 0),
          actions: "step",
          guard: "positiveStep",
        },
        SIDE:
          step === 0
            ? {
                target: leafName(region, depth, 1),
                actions: "side",
                guard: "allowedSide",
              }
            : undefined,
        ...(region === 0
          ? {
              CONFLICT: {
                target: leafName(region, depth, step === 0 ? 1 : 0),
                actions: "conflict" as const,
              },
            }
          : {}),
        COMPLETE: `#generated.session.work.region${region}.done`,
      },
    }
  }

  const regionOrder = shuffle(
    Array.from({ length: regions }, (_, index) => index),
    next,
  )

  for (const region of regionOrder) {
    let nested: { initial: string; states: Record<string, GeneratedNode> } = {
      initial: leafName(region, depth, 0),
      states: {
        [leafName(region, depth, 0)]: leaf(region, 0),
        [leafName(region, depth, 1)]: leaf(region, 1),
      },
    }

    for (let level = depth - 1; level >= 1; level -= 1) {
      const name = `r${region}level${level}`

      nested = {
        initial: name,
        states: {
          [name]: {
            meta: { witness: `seed:${seed}:${name}` },
            entry: () => {
              lifecycle.push(`${name}+`)
            },
            exit: () => {
              lifecycle.push(`${name}-`)
            },
            ...nested,
          },
        },
      }
    }

    const regionName = `region${region}`

    states[regionName] = {
      initial: nested.initial,
      states: {
        ...nested.states,
        done: {
          type: "final",
          meta: { witness: `seed:${seed}:${regionName}:done` },
        },
      },
      on: region === 1 ? { CONFLICT: "#generated.outside" } : {},
      meta: { witness: `seed:${seed}:${regionName}` },
      entry: () => {
        lifecycle.push(`${regionName}+`)
      },
      exit: () => {
        lifecycle.push(`${regionName}-`)
      },
    }
  }

  const session: GeneratedNode = {
    initial: "work",
    meta: { witness: `seed:${seed}:session` },
    entry: () => {
      lifecycle.push("session+")
    },
    exit: () => {
      lifecycle.push("session-")
    },
    on: {
      STEP: { actions: "fallback" },
      SIDE: { actions: "fallback" },
      LEAVE: "#generated.outside",
      CONFLICT: "#generated.outside",
      REENTER: { target: "#generated.session", reenter: true },
    },
    states: {
      work: {
        type: "parallel",
        meta: { witness: `seed:${seed}:work` },
        onDone: { target: "settled", actions: "completed" },
        entry: () => {
          lifecycle.push("work+")
        },
        exit: () => {
          lifecycle.push("work-")
        },
        states,
      },
      settled: {
        meta: { witness: `seed:${seed}:settled` },
        entry: () => {
          lifecycle.push("settled+")
        },
        exit: () => {
          lifecycle.push("settled-")
        },
        on: { CONTINUE: "work" },
      },
      memory: { type: "history", history },
    },
  }
  const outside: GeneratedNode = {
    meta: { witness: `seed:${seed}:outside` },
    entry: () => {
      lifecycle.push("outside+")
    },
    exit: () => {
      lifecycle.push("outside-")
    },
    on: { RETURN: { target: "#generated.session.memory", actions: "resume" } },
  }
  const finished: GeneratedNode = {
    type: "final",
    meta: { witness: `seed:${seed}:finished` },
    entry: () => {
      lifecycle.push("finished+")
    },
  }
  const configuration: GeneratedNode & {
    context: () => TraceContext
    output: (args: { context: TraceContext }) => number
  } = {
    id: "generated",
    initial: "session",
    context: (): TraceContext => ({
      marker: seed,
      steps: 0,
      score: 0,
      side: 0,
      conflicts: 0,
      fallbacks: 0,
      resumes: 0,
      completed: 0,
    }),
    output: ({ context }: { context: TraceContext }) =>
      context.score + context.completed * 100,
    meta: { witness: `seed:${seed}:root` },
    on: { FINALIZE: { target: ".finished" } },
    states: { session, outside, finished },
  }
  const prefix: TraceEvent[] = [
    { type: "STEP", amount: 2 },
    { type: "SIDE", allow: true },
    { type: "LEAVE" },
    { type: "RETURN" },
    { type: "SIDE", allow: false },
    { type: "REENTER" },
    { type: "SIDE", allow: true },
    { type: "CONFLICT" },
    { type: "RETURN" },
    { type: "REENTER" },
    { type: "COMPLETE" },
    { type: "CONTINUE" },
  ]
  const tail = Array.from(
    { length: 24 },
    () => eventPool[(next() >>> 16) % eventPool.length]!,
  )
  const suffix: TraceEvent[] = [
    { type: "RETURN" },
    { type: "REENTER" },
    { type: "COMPLETE" },
    { type: "CONTINUE" },
    { type: "FINALIZE" },
  ]

  return {
    configuration,
    exitWins: regionOrder.indexOf(1) < regionOrder.indexOf(0),
    events: [...prefix, ...tail, ...suffix],
  }
}

function expectedTrace(
  regions: number,
  depth: number,
  history: "shallow" | "deep",
  exitWins: boolean,
  seed: number,
) {
  let mode: "work" | "settled" | "outside" | "finished" = "work"
  let leaves = Array<number>(regions).fill(0)
  let memory: { mode: "work" | "settled"; leaves: number[] } = {
    mode: "work",
    leaves: [...leaves],
  }
  const context: TraceContext = {
    marker: seed,
    steps: 0,
    score: 0,
    side: 0,
    conflicts: 0,
    fallbacks: 0,
    resumes: 0,
    completed: 0,
  }
  const leave = () => {
    if (mode === "work" || mode === "settled") {
      memory = { mode, leaves: [...leaves] }
      mode = "outside"
    }
  }

  const view = () => {
    const active = new Set<string>()
    let value: unknown = mode

    if (mode === "work") {
      active.add("session").add("work")
      value = {
        session: {
          work: Object.fromEntries(
            leaves.map((step, region) => {
              active.add(`region${region}`).add(leafName(region, depth, step))
              let nested: unknown = leafName(region, depth, step)

              for (let level = depth - 1; level >= 1; level--) {
                const name = `r${region}level${level}`

                active.add(name)
                nested = { [name]: nested }
              }

              return [`region${region}`, nested]
            }),
          ),
        },
      }
    } else if (mode === "settled") {
      active.add("session").add("settled")
      value = { session: "settled" }
    } else active.add(mode)

    return {
      value,
      active,
      context: { ...context },
      status: mode === "finished" ? "done" : "active",
    }
  }

  return {
    view,
    send(event: TraceEvent) {
      switch (event.type) {
        case "STEP":
          if (mode === "work" && event.amount > 0) {
            leaves = leaves.map((step) => 1 - step)
            context.steps += regions
            context.score += regions * event.amount
          } else if (mode === "work" || mode === "settled") context.fallbacks++
          break
        case "SIDE":
          if (mode === "settled") context.fallbacks++
          else if (mode === "work") {
            const eligible = leaves.filter((step) => step === 0).length

            if (event.allow) {
              context.side += eligible
              leaves = leaves.map(() => 1)
            } else if (eligible === regions) context.fallbacks++
          }

          break
        case "CONFLICT":
          if (mode === "work" && !exitWins) {
            leaves[0] = 1 - leaves[0]!
            context.conflicts++
          } else leave()
          break
        case "LEAVE":
          leave()
          break
        case "RETURN":
          if (mode === "outside") {
            mode = memory.mode
            leaves =
              history === "deep"
                ? [...memory.leaves]
                : Array<number>(regions).fill(0)
            context.resumes++
          }

          break
        case "REENTER":
          if (mode === "work" || mode === "settled") {
            mode = "work"
            leaves = Array<number>(regions).fill(0)
          }

          break
        case "COMPLETE":
          if (mode === "work") {
            mode = "settled"
            context.completed++
          }

          break
        case "CONTINUE":
          if (mode === "settled") {
            mode = "work"
            leaves = Array<number>(regions).fill(0)
          }

          break
        case "FINALIZE":
          mode = "finished"
          break
        case "NOOP":
          break
      }
    },
  }
}

describe("seeded generated statechart invariants", () => {
  for (const seed of [0x12a4, 0x5eed, 0xc0ffee, 0x7f4a])
    for (const regions of [2, 3])
      for (const depth of [1, 2, 3])
        for (const history of ["shallow", "deep"] as const) {
          it(`seed=0x${seed.toString(16)} regions=${regions} depth=${depth} ${history}`, () => {
            const lifecycle: string[] = []
            const generated = generatedCase(
              seed,
              regions,
              depth,
              history,
              lifecycle,
            )
            const machine = engine
              .setup({
                types: {} as {
                  context: TraceContext
                  events: TraceEvent
                  output: number
                },
                actions: {
                  step: engine.assign<TraceContext, CausalEvent<TraceEvent>>(
                    stepContext,
                  ),
                  side: engine.assign<TraceContext, CausalEvent<TraceEvent>>(
                    ({ context }) => ({ side: context.side + 1 }),
                  ),
                  conflict: engine.assign<
                    TraceContext,
                    CausalEvent<TraceEvent>
                  >(({ context }) => ({ conflicts: context.conflicts + 1 })),
                  fallback: engine.assign<
                    TraceContext,
                    CausalEvent<TraceEvent>
                  >(({ context }) => ({ fallbacks: context.fallbacks + 1 })),
                  resume: engine.assign<TraceContext, CausalEvent<TraceEvent>>(
                    ({ context }) => ({ resumes: context.resumes + 1 }),
                  ),
                  completed: engine.assign<
                    TraceContext,
                    CausalEvent<TraceEvent>
                  >(({ context }) => ({ completed: context.completed + 1 })),
                },
                guards: {
                  positiveStep: ({ event }) =>
                    event.type === "STEP" && event.amount > 0,
                  allowedSide: ({ event }) =>
                    event.type === "SIDE" && event.allow,
                },
              })
              .createMachine(generated.configuration)
            const actor = engine.createActor(machine)
            const expected = expectedTrace(
              regions,
              depth,
              history,
              generated.exitWins,
              seed,
            )
            const assertState = () => {
              const snapshot = actor.getSnapshot()
              const view = expected.view()

              expect(snapshot.value).toEqual(view.value)
              expect(snapshot.context).toEqual(view.context)
              expect(snapshot.status).toBe(view.status)
              expect(new Set(Object.values(snapshot.getMeta()))).toEqual(
                new Set(
                  ["root", ...view.active].map((name) => ({
                    witness: `seed:${seed}:${name}`,
                  })),
                ),
              )
              const balance = new Map<string, number>()

              for (const entry of lifecycle) {
                const name = entry.slice(0, -1)
                const count =
                  (balance.get(name) ?? 0) + (entry.endsWith("+") ? 1 : -1)

                expect(
                  count,
                  `unbalanced lifecycle for ${name}`,
                ).toBeGreaterThanOrEqual(0)
                expect(
                  count,
                  `duplicate entry for ${name}`,
                ).toBeLessThanOrEqual(1)
                balance.set(name, count)
              }

              expect(
                new Set(
                  [...balance]
                    .filter(([, count]) => count === 1)
                    .map(([name]) => name),
                ),
              ).toEqual(view.active)
              expect(snapshot.output).toBe(
                view.status === "done"
                  ? view.context.score + view.context.completed * 100
                  : undefined,
              )
            }

            try {
              actor.start()
              assertState()

              for (const event of generated.events) {
                const before = expected.view()
                const logSize = lifecycle.length

                expected.send(event)
                actor.send(event)
                assertState()
                const unchanged =
                  event.type !== "REENTER" &&
                  JSON.stringify(before.value) ===
                    JSON.stringify(expected.view().value)

                expect(unchanged && lifecycle.length !== logSize).toBe(false)
              }
            } finally {
              actor.stop()
            }
          })
        }
})
