import { expect, it } from "vitest"
import { assign, fromPromise, setup } from "../src/index.js"
import {
  defineScenario,
  recordScenario,
  serviceCases,
} from "../src/verification.js"

it("records real transition inspections without running actions or service implementations", async () => {
  let effects = 0
  const request = fromPromise<number>(() => {
    effects++

    return 99
  })
  const machine = setup({
    types: {} as { events: { type: "START" } },
    actors: { request },
  }).createMachine({
    id: "isolated",
    initial: "ready",
    entry: () => {
      effects++
    },
    states: {
      ready: { on: { START: "loading" } },
      loading: {
        invoke: { src: "request", onDone: "done" },
      },
      done: { type: "final" },
    },
  })
  const definition = defineScenario(machine, {
    name: "isolated run",
    services: [serviceCases(request, { resolve: [7] })],
    steps: [
      { type: "event", event: { type: "START" } },
      { type: "resolve", service: 0, outcome: 0 },
    ],
  })
  const recording = await definition.record()
  const edgeIds = new Set(machine.getGraph().edges.map((edge) => edge.id))

  expect(definition.machine).toBe(machine)
  expect(recording.status).toBe("recorded")
  expect(recording.machineId).toBe("isolated")
  expect(
    recording.frames.some((frame) =>
      frame.inspections.some(
        (inspection) =>
          inspection.type === "transition" &&
          inspection.transitionId !== undefined &&
          edgeIds.has(inspection.transitionId),
      ),
    ),
  ).toBe(true)
  expect(recording.frames.at(-1)?.snapshot.status).toBe("done")
  expect(effects).toBe(0)
})

it("records reject, retry, and resolution using invocation-indexed service ids", async () => {
  const request = fromPromise<string, { attempt: number }>(async () => "real")
  const machine = setup({
    types: {} as {
      context: { attempt: number }
      events: { type: "RETRY" }
    },
    actors: { request },
  }).createMachine({
    id: "retrying",
    context: { attempt: 0 },
    initial: "loading",
    states: {
      loading: {
        invoke: {
          src: "request",
          input: ({ context }) => ({ attempt: context.attempt }),
          onDone: "done",
          onError: "waiting",
        },
      },
      waiting: {
        on: {
          RETRY: {
            target: "loading",
            actions: assign(({ context }) => ({
              attempt: context.attempt + 1,
            })),
          },
        },
      },
      done: { type: "final" },
    },
  })
  const recording = await recordScenario(machine, {
    name: "retry after rejection",
    services: [
      serviceCases(request, { resolve: ["receipt"], reject: ["offline"] }),
    ],
    steps: [
      { type: "reject", service: 0, outcome: 0 },
      { type: "event", event: { type: "RETRY" } },
      { type: "resolve", service: 1, outcome: 0 },
    ],
  })

  expect(recording.status).toBe("recorded")
  expect(recording.frames.at(-1)?.snapshot.status).toBe("done")
  expect(recording.frames.at(-1)?.snapshot.context).toEqual({ attempt: 1 })
  expect(
    recording.frames
      .filter((frame) => frame.services.length > 0)
      .map((frame) => frame.services.map((service) => service.id))
      .flat(),
  ).toContain(1)
})

it("advances virtual timers and records all active parallel leaves", async () => {
  const timed = setup({
    types: {} as { events: { type: "NEVER" } },
  }).createMachine({
    initial: "waiting",
    states: {
      waiting: { after: { 25: "done" } },
      done: { type: "final" },
    },
  })
  const timerRecording = await recordScenario(timed, {
    name: "timeout",
    steps: [{ type: "timer", delay: 25 }],
  })
  const parallel = setup({
    types: {} as { events: { type: "NEVER" } },
  }).createMachine({
    initial: "work",
    states: {
      work: {
        type: "parallel",
        states: {
          left: { initial: "active", states: { active: {} } },
          right: { initial: "active", states: { active: {} } },
        },
      },
    },
  })
  const parallelRecording = await recordScenario(parallel, {
    name: "parallel start",
    steps: [],
  })

  expect(timerRecording.status).toBe("recorded")
  expect(timerRecording.frames.at(-1)?.time).toBe(25)
  expect(timerRecording.frames.at(-1)?.snapshot.status).toBe("done")
  expect(parallelRecording.frames[0]?.snapshot.active).toEqual(
    expect.arrayContaining([
      "machine.work.left.active",
      "machine.work.right.active",
    ]),
  )
})

it("returns useful failed recordings for invalid invocation indexes", async () => {
  const machine = setup({
    types: {} as { events: { type: "NEVER" } },
  }).createMachine({
    initial: "ready",
    states: { ready: {} },
  })
  const recording = await recordScenario(machine, {
    name: "bad invocation",
    steps: [{ type: "resolve", service: 3, outcome: 0 }],
  })

  expect(recording.status).toBe("failed")
  expect(recording.error).toContain("replay.service.3")
  expect(recording.frames).toEqual([])
})

it("validates scenario definitions synchronously with step paths", () => {
  const machine = setup({
    types: {} as { events: { type: "NEVER" } },
  }).createMachine({
    initial: "ready",
    states: { ready: {} },
  })

  expect(() =>
    defineScenario(machine, {
      name: "bad definition",
      steps: [
        { type: "stop" },
        { type: "stop" },
        { type: "resolve", service: -1, outcome: 0 },
      ],
    }),
  ).toThrow("scenario.steps[2].service")
})
