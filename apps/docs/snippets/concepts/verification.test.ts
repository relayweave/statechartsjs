import { assign, fromPromise, setup } from "@relayweave/statecharts"
import {
  checkMachine,
  defineCheck,
  defineScenario,
  serviceCases,
} from "@relayweave/statecharts/verification"
import { expect, test } from "vitest"
import {
  checkCancellation,
  createPublishing,
  findAndReplay,
  publishingCheck,
  publishingOptions,
  retryScenario,
} from "./verification"

test("a requirement that holds in every explored sequence reports bounded", async () => {
  const report = await publishingCheck.run()

  expect(report.status).toBe("bounded")
  expect(report.counterexample).toBeUndefined()
  expect(report.checked).toEqual(["Published documents require approval"])
  expect(report.scope).toMatchObject({ depth: 3, executions: 1000 })
})

test("removing the guard makes the check violated, with the shortest failing sequence", async () => {
  const { report } = await findAndReplay()

  expect(report.status).toBe("violated")
  expect(report.counterexample?.rule).toBe(
    "Published documents require approval",
  )
  expect(
    report.counterexample?.frames.map((frame) =>
      frame.step?.type === "event" ? frame.step.event.type : null,
    ),
  ).toEqual([null, "APPROVE", "EDIT", "PUBLISH"])
})

test("replaying a counterexample's steps reproduces its frames", async () => {
  const { report, frames } = await findAndReplay()

  expect(frames).toEqual(report.counterexample?.frames)
  expect(frames.at(-1)?.snapshot.value).toBe("published")
  expect(frames.at(-1)?.snapshot.context).toEqual({ approved: false })
})

test("bounded is not proof: the same bug is invisible below its depth", async () => {
  const broken = createPublishing(false)

  expect(
    (
      await checkMachine(
        broken,
        publishingOptions({ depth: 2, executions: 1000 }),
      )
    ).status,
  ).toBe("bounded")
  expect(
    (
      await checkMachine(
        broken,
        publishingOptions({ depth: 3, executions: 1000 }),
      )
    ).status,
  ).toBe("violated")
})

test("an exhausted execution budget is incomplete, never a pass", async () => {
  const report = await checkMachine(
    createPublishing(true),
    publishingOptions({ depth: 8, executions: 2 }),
  )

  expect(report.status).toBe("incomplete")
  expect(report.explored).toBe(2)
})

test("a service with no declared outcomes is incomplete", async () => {
  const request = fromPromise<number>(() => 1)
  const machine = setup({ actors: { request } }).createMachine({
    invoke: { src: "request", onError: {} },
  })
  const report = await checkMachine(machine, {
    name: "Missing environment",
    events: [],
    invariants: { Valid: () => true },
    bounds: { depth: 1, executions: 20 },
  })

  expect(report.status).toBe("incomplete")
  expect(report.reason).toContain("declare serviceCases")
})

test("a check with no requirements is rejected, and a throwing predicate is incomplete", async () => {
  const machine = createPublishing(true)

  expect(() =>
    defineCheck(machine, {
      name: "Empty",
      events: [],
      invariants: {},
      bounds: { depth: 0, executions: 1 },
    }),
  ).toThrow(/at least one requirement/)
  const report = await checkMachine(machine, {
    name: "Broken predicate",
    events: [],
    invariants: {
      Requirement: () => {
        throw new Error("assertion unavailable")
      },
    },
    bounds: { depth: 0, executions: 1 },
  })

  expect(report.status).toBe("incomplete")
  expect(report.reason).toContain("assertion unavailable")
})

test("verification runs the real machine but not your actions or services", async () => {
  let actionCalls = 0
  let serviceCalls = 0
  const save = fromPromise<number>(() => {
    serviceCalls++

    return 1
  })
  const machine = setup({
    types: {} as { events: { type: "GO" } },
    actors: { save },
  }).createMachine({
    initial: "idle",
    states: {
      idle: {
        on: {
          GO: {
            target: "saving",
            actions: () => {
              actionCalls++
            },
          },
        },
      },
      saving: { invoke: { src: "save", onDone: "done" } },
      done: { type: "final" },
    },
  })
  const report = await checkMachine(machine, {
    name: "Reaches done",
    events: [{ type: "GO" }],
    services: [serviceCases(save, { resolve: [1] })],
    invariants: { "Never done": (snapshot) => !snapshot.matches("done") },
    bounds: { depth: 2, executions: 100 },
  })

  expect(report.status).toBe("violated") // the real transitions did run
  expect(actionCalls).toBe(0)
  expect(serviceCalls).toBe(0)
})

test("timers run on virtual time, and timers: false leaves them out of scope", async () => {
  const machine = setup({}).createMachine({
    initial: "waiting",
    states: {
      waiting: { after: { 3_600_000: "expired" } },
      expired: {},
    },
  })
  const options = {
    name: "Never expires",
    events: [],
    invariants: {
      "Still waiting": (snapshot: { matches(v: string): boolean }) =>
        snapshot.matches("waiting"),
    },
    bounds: { depth: 2, executions: 20 },
  }
  const withTimers = await checkMachine(machine, options)

  expect(withTimers.status).toBe("violated")
  expect(withTimers.counterexample?.frames.at(-1)?.time).toBe(3_600_000)
  expect(
    (await checkMachine(machine, { ...options, timers: false })).status,
  ).toBe("bounded")
})

test("cancellation: late results from a cancelled request cannot change the machine", async () => {
  const sound = await checkCancellation(true)

  expect(sound.status).toBe("bounded")
})

test("the same check finds a machine that records a result after a cancel that does not leave the state", async () => {
  const broken = await checkCancellation(false)

  expect(broken.status).toBe("violated")
  expect(broken.counterexample?.frames.at(-1)?.snapshot.context).toMatchObject({
    cancelled: true,
    receipt: 7,
  })
})

test("a scenario replays an explicit sequence on the real engine", async () => {
  const definition = retryScenario()
  const recording = await definition.record()

  expect(recording.status).toBe("recorded")
  expect(recording.machineId).toBe("machine")
  expect(recording.frames.at(-1)?.snapshot.status).toBe("done")
  expect(recording.frames.at(-1)?.snapshot.context).toMatchObject({
    attempt: 2,
    receipt: 7,
  })
  expect(
    recording.frames.flatMap((frame) => frame.services.map((s) => s.id)),
  ).toContain(1)
})

test("a scenario step that cannot be replayed returns a failed recording instead of throwing", async () => {
  const request = fromPromise<number, { attempt: number }>(() => 1)
  const machine = setup({
    types: {} as { events: { type: "START" } },
    actors: { request },
  }).createMachine({
    initial: "idle",
    states: {
      idle: { on: { START: "loading" } },
      loading: {
        invoke: { src: "request", input: { attempt: 1 }, onDone: "done" },
      },
      done: { type: "final" },
    },
  })
  const recording = await defineScenario(machine, {
    name: "Bad outcome index",
    services: [serviceCases(request, { resolve: [1] })],
    steps: [
      { type: "event", event: { type: "START" } },
      { type: "resolve", service: 0, outcome: 5 },
    ],
  }).record()

  expect(recording.status).toBe("failed")
  expect(recording.error).toBeTypeOf("string")
})

test("requirements run against every settled snapshot, starting with the initial one", async () => {
  const seen: string[] = []
  const machine = setup({
    types: {} as { events: { type: "GO" } },
  }).createMachine({
    initial: "a",
    states: { a: { on: { GO: "b" } }, b: {} },
  })
  const report = await checkMachine(machine, {
    name: "Collect",
    events: [{ type: "GO" }],
    invariants: {
      Observe: (snapshot) => {
        seen.push(String(snapshot.value))

        return true
      },
    },
    bounds: { depth: 1, executions: 10 },
  })

  expect(report.status).toBe("bounded")
  expect(seen).toContain("a") // the initial snapshot
  expect(seen).toContain("b") // after GO
})

test("stop: true adds stopping the actor to the operations explored", async () => {
  const machine = setup({
    types: {} as { events: { type: "GO" } },
  }).createMachine({})
  const options = {
    name: "Never stopped",
    events: [],
    invariants: {
      "Stays active": (snapshot: { status: string }) =>
        snapshot.status === "active",
    },
    bounds: { depth: 1, executions: 10 },
  }

  expect((await checkMachine(machine, options)).status).toBe("bounded")
  const stopping = await checkMachine(machine, { ...options, stop: true })

  expect(stopping.status).toBe("violated")
  expect(stopping.counterexample?.frames.at(-1)?.step).toEqual({
    type: "stop",
  })
})

test("an actor that fails during exploration is a violation; a scenario still records it", async () => {
  const machine = setup({
    types: {} as { events: { type: "GO" }; context: { n: number } },
  }).createMachine({
    context: { n: 0 },
    on: {
      GO: {
        actions: assign(() => {
          throw new Error("reducer failed")
        }),
      },
    },
  })
  const report = await checkMachine(machine, {
    name: "Reducers do not throw",
    events: [{ type: "GO" }],
    invariants: { Always: () => true },
    bounds: { depth: 1, executions: 10 },
  })

  expect(report.status).toBe("violated")
  expect(report.counterexample?.frames.at(-1)?.snapshot.status).toBe("error")

  const recording = await defineScenario(machine, {
    name: "Fails on GO",
    steps: [{ type: "event", event: { type: "GO" } }],
  }).record()

  expect(recording.status).toBe("recorded")
  expect(recording.frames.at(-1)?.snapshot.status).toBe("error")
})
