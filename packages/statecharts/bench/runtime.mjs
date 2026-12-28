// Runtime throughput of the built package: `pnpm --filter @relayweave/statecharts bench`.
// Numbers are machine-dependent; compare runs on the same machine only.
// This is a measuring tool, not a test: nothing here gates CI.
// Set RELAYWEAVE_DIST to compare another build, for example a copy of an older dist.
const {
  assign,
  createActor,
  createMachine,
  event,
  initialTransition,
  setup,
  transition,
} = await import(process.env.RELAYWEAVE_DIST ?? "../dist/index.js")

const results = []

// Best of several rounds of process CPU time: robust against other processes competing for
// the machine, which inflates wall-clock time but not the time this process spends.
function measure(label, iterations, run) {
  run(Math.min(iterations, 2000))
  let best = Infinity

  for (let round = 0; round < 5; round++) {
    const started = process.cpuUsage()

    run(iterations)
    const used = process.cpuUsage(started)

    best = Math.min(best, (used.user + used.system) / 1000)
  }

  results.push({
    benchmark: label,
    "ops/s": Math.round((iterations / best) * 1000).toLocaleString("en"),
    "ns/op": Math.round((best / iterations) * 1e6).toLocaleString("en"),
  })
}

const toggle = setup({
  types: { context: /** @type {{ n: number }} */ ({}) },
  events: { T: event() },
}).createMachine({
  initial: "off",
  context: { n: 0 },
  states: {
    off: {
      on: {
        T: {
          target: "on",
          actions: assign(({ context }) => ({ n: context.n + 1 })),
        },
      },
    },
    on: { on: { T: "off" } },
  },
})

const size = 50
const ring = (count) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      `s${index}`,
      {
        on: {
          NEXT: {
            target: `s${(index + 1) % count}`,
            actions: assign(({ context }) => ({ n: context.n + 1 })),
          },
          STAY: {},
        },
      },
    ]),
  )
const large = createMachine({
  initial: "s0",
  context: { n: 0, items: [1, 2, 3], nested: { a: { b: 1 } } },
  states: ring(size),
})
const parallel = createMachine({
  type: "parallel",
  context: {},
  states: Object.fromEntries(
    Array.from({ length: 6 }, (_, region) => [
      `r${region}`,
      {
        initial: "a",
        states: { a: { on: { GO: "b" } }, b: { on: { GO: "a" } } },
      },
    ]),
  ),
})

measure("createMachine, 50 states", 500, (count) => {
  for (let index = 0; index < count; index++)
    createMachine({ initial: "s0", context: { n: 0 }, states: ring(size) })
})
measure("createActor + start", 20_000, (count) => {
  for (let index = 0; index < count; index++) createActor(toggle).start()
})

const sends = [
  ["send: toggle with assign", toggle, "T"],
  ["send: 50-state ring with assign", large, "NEXT"],
  ["send: targetless handler", large, "STAY"],
  ["send: event no state handles", large, "UNKNOWN"],
  ["send: parallel, 6 regions", parallel, "GO"],
]

for (const [label, machine, type] of sends) {
  const actor = createActor(machine).start()
  const sent = { type }

  measure(label, 100_000, (count) => {
    for (let index = 0; index < count; index++) actor.send(sent)
  })
}

{
  const actor = createActor(toggle).start()

  actor.subscribe(() => {})
  measure("send: toggle with a subscriber", 100_000, (count) => {
    for (let index = 0; index < count; index++) actor.send({ type: "T" })
  })
}

{
  const actor = createActor(toggle, { inspect: () => {} }).start()

  measure("send: toggle with inspection", 60_000, (count) => {
    for (let index = 0; index < count; index++) actor.send({ type: "T" })
  })
}

{
  let [snapshot] = initialTransition(toggle)

  measure("transition(): toggle", 100_000, (count) => {
    for (let index = 0; index < count; index++)
      [snapshot] = transition(toggle, snapshot, { type: "T" })
  })
}

console.table(results)
