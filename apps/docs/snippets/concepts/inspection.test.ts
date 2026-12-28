import {
  createActor,
  createMachine,
  emit,
  fromPromise,
  parseGraph,
  raise,
  type InspectionEvent,
  restoreActor,
} from "@relayweave/statecharts"
import { afterEach, expect, test, vi } from "vitest"
import {
  createRecorder,
  exportGraph,
  importGraph,
  publishWithoutApproval,
  reviewMachine,
} from "./inspection"
import { ManualClock } from "./time-and-delays"

import type { UnhandledActorError } from "@relayweave/statecharts"

/** Collects actor failures that nobody subscribed to, instead of printing them. */
function captureReports() {
  const reports: UnhandledActorError[] = []

  return {
    reports,
    reportError: (error: UnhandledActorError) => {
      reports.push(error)
    },
  }
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve()
}

afterEach(() => {
  vi.unstubAllGlobals()
})

test("the graph is plain data that round-trips through JSON and parseGraph", () => {
  const graph = importGraph(exportGraph())

  expect(graph).toEqual(reviewMachine.getGraph())
  expect(graph.version).toBe(2)
  expect(graph.nodes.map((node) => node.id)).toEqual([
    "review",
    "review.editing",
    "review.published",
    "review.blocked",
  ])
})

test("an exported graph carries names, not code", () => {
  const publish = reviewMachine
    .getGraph()
    .edges.filter((edge) => edge.event === "PUBLISH")

  // The guard is only a label. Its body is not part of the graph.
  expect(publish.map((edge) => [edge.order, edge.guard])).toEqual([
    [0, "guard"],
    [1, undefined],
  ])
  expect(publish.map((edge) => edge.targets)).toEqual([
    ["review.published"],
    ["review.blocked"],
  ])
  expect(exportGraph()).not.toContain("context.approved")
})

test("conditions keep their written order and a handler without a target is distinct", () => {
  const edges = reviewMachine.getGraph().edges
  const approve = edges.find((edge) => edge.event === "APPROVE")

  expect(approve).toMatchObject({ targets: [], forbidden: false })
  const blocked = createMachine({
    initial: "a",
    states: { a: { on: { GO: undefined } } },
  }).getGraph()

  expect(blocked.edges.find((edge) => edge.event === "GO")).toMatchObject({
    forbidden: true,
    targets: [],
  })
})

test("parseGraph rejects malformed or foreign data and never evaluates it", () => {
  const graph = reviewMachine.getGraph()

  expect(() => parseGraph({ ...graph, version: 1 })).toThrow(/graph\.version/)
  expect(() => parseGraph({ ...graph, nodes: "alert(1)" })).toThrow(
    /graph\.nodes/,
  )
  expect(() => parseGraph("not a graph")).toThrow(/expected object/)
  expect(() => importGraph("{")).toThrow(SyntaxError)
})

test("records carry a version, a rising sequence and the actor id", () => {
  const records = publishWithoutApproval()

  expect(records.every((record) => record.version === 1)).toBe(true)
  expect(records.map((record) => record.sequence)).toEqual(
    records.map((_record, index) => index + 1),
  )
  expect(new Set(records.map((record) => record.actorId)).size).toBe(1)
  expect(records.map((record) => record.type)).toEqual([
    "created",
    "started",
    "entry",
    "entry",
    "snapshot",
    "event",
    "guard",
    "exit",
    "transition",
    "entry",
    "snapshot",
    "stopped",
    "snapshot",
  ])
})

test("guard evidence comes from the evaluation that selected the transition", () => {
  let evaluations = 0
  const machine = createMachine({
    initial: "editing",
    states: {
      editing: {
        on: {
          PUBLISH: [
            {
              guard: () => {
                evaluations++

                return false
              },
              target: "published",
            },
            { target: "blocked" },
          ],
        },
      },
      published: {},
      blocked: {},
    },
  })
  const records: InspectionEvent[] = []
  const actor = createActor(machine, {
    inspect: (record) => records.push(record),
  }).start()

  actor.send({ type: "PUBLISH" })
  const edges = machine.getGraph().edges
  const guard = records.find((record) => record.type === "guard")
  const transition = records.find((record) => record.type === "transition")

  expect(evaluations).toBe(1) // inspecting did not call the guard again
  expect(guard?.result).toBe(false)
  expect(guard?.transitionId).toBe(edges[0]?.id)
  expect(transition?.transitionId).toBe(edges[1]?.id) // the fallback ran
  expect(actor.getSnapshot().value).toBe("blocked")
  actor.stop()
})

test("a passing guard is not proof its transition ran: a conflict names the winner", () => {
  const machine = createMachine({
    initial: "work",
    states: {
      work: {
        type: "parallel",
        states: {
          first: { on: { GO: { target: "#finished", guard: () => true } } },
          second: { on: { GO: { target: "#other", guard: () => true } } },
        },
      },
      finished: { id: "finished" },
      other: { id: "other" },
    },
  })
  const records: InspectionEvent[] = []
  const actor = createActor(machine, {
    inspect: (record) => records.push(record),
  }).start()

  actor.send({ type: "GO" })
  const edges = machine.getGraph().edges.filter((edge) => edge.event === "GO")

  expect(
    records.filter((record) => record.type === "guard").map((r) => r.result),
  ).toEqual([true, true])
  expect(
    records
      .filter((record) => record.type === "transition")
      .map((record) => record.transitionId),
  ).toEqual([edges[0]?.id])
  expect(
    records.find((record) => record.type === "transition-conflict")?.detail,
  ).toEqual({ winner: edges[0]?.id, reason: "overlapping exit sets" })
  actor.stop()
})

test("records see the event object, and a recorder decides what to keep", () => {
  const raw: InspectionEvent[] = []
  const recorder = createRecorder(100)
  const actor = createActor(reviewMachine, {
    inspect: (record) => {
      raw.push(record)
      recorder.inspect(record)
    },
  }).start()

  actor.send({ type: "APPROVE", comment: "top secret" })
  actor.stop()

  expect(JSON.stringify(raw)).toContain("top secret")
  expect(JSON.stringify(recorder.records)).not.toContain("top secret")
  expect(recorder.records.some((record) => "event" in record)).toBe(false)
  expect(recorder.records.some((record) => "snapshot" in record)).toBe(false)
})

test("a bounded recorder keeps only the newest records", () => {
  const records = publishWithoutApproval(3)

  expect(records.map((record) => record.type)).toEqual([
    "snapshot",
    "stopped",
    "snapshot",
  ])
  expect(records.map((record) => record.sequence)).toEqual([11, 12, 13])
})

test("a failing inspector is reported to the host and never changes execution", () => {
  const reported: (() => void)[] = []

  vi.stubGlobal("queueMicrotask", (callback: () => void) => {
    reported.push(callback)
  })
  const failure = new Error("inspector failure")
  const actor = createActor(
    createMachine({
      initial: "a",
      states: { a: { on: { GO: "b" } }, b: {} },
    }),
    {
      inspect: () => {
        throw failure
      },
    },
  ).start()

  actor.send({ type: "GO" })
  expect(actor.getSnapshot().value).toBe("b")
  expect(actor.getSnapshot().status).toBe("active")
  expect(reported.length).toBeGreaterThan(0)
  expect(reported[0]).toThrow(failure)
  actor.stop()
})

test("parseGraph checks references and condition order, not only field types", () => {
  const graph = reviewMachine.getGraph()
  const edges = graph.edges

  expect(() =>
    parseGraph({
      ...graph,
      edges: edges.map((edge, index) =>
        index === 0 ? { ...edge, targets: ["review.nowhere"] } : edge,
      ),
    }),
  ).toThrow(/targets/)
  expect(() =>
    parseGraph({
      ...graph,
      edges: edges.map((edge, index) =>
        index === 2 ? { ...edge, order: 0 } : edge,
      ),
    }),
  ).toThrow(/order/)
})

test("one run can produce every record type the page lists", async () => {
  const { reports, reportError } = captureReports()

  const types = new Set<string>()
  const inspect = (record: InspectionEvent) => types.add(record.type)

  const basics = createActor(
    createMachine({
      on: {
        GO: {
          actions: [() => {}, raise({ type: "NEXT" }), emit({ type: "n" })],
        },
        BLOCK: undefined,
      },
    }),
    { reportError, inspect },
  ).start()

  basics.send({ type: "GO" })
  basics.send({ type: "BLOCK" })
  basics.send({ type: "UNKNOWN" })
  basics.stop()

  const conflict = createActor(
    createMachine({
      type: "parallel",
      states: {
        first: { on: { GO: { target: "#one" } } },
        second: { on: { GO: { target: "#two" } } },
        one: { id: "one" },
        two: { id: "two" },
      },
    }),
    { reportError, inspect },
  )

  conflict.start().send({ type: "GO" })
  conflict.stop()

  const clock = new ManualClock()
  const services = createActor(
    createMachine({
      initial: "ok",
      states: {
        ok: {
          invoke: {
            src: fromPromise<void, void>(async () => {}),
            onDone: "bad",
          },
        },
        bad: {
          invoke: {
            src: fromPromise<void, void>(() => Promise.reject(new Error("x"))),
            onError: "timed",
          },
        },
        timed: {
          after: { 10: "end" },
          on: { CANCEL: "end" },
        },
        end: { type: "final" },
      },
    }),
    { reportError, inspect, clock },
  ).start()

  await settle()
  await settle()
  services.send({ type: "CANCEL" })

  const timer = createActor(createMachine({ after: { 10: {} } }), {
    reportError,
    inspect,
    clock,
  }).start()

  clock.advance(10)
  timer.stop()

  const failing = createActor(
    createMachine({
      entry: () => {
        throw new Error("action failed")
      },
    }),
    { reportError, inspect },
  ).start()

  const saved = createActor(createMachine({ version: "1" }), {
    reportError,
  }).start()
  const restored = restoreActor(createMachine({ version: "1" }), {
    reportError,
    snapshot: saved.getPersistedSnapshot(),
    restore: { context: () => ({}) },
    inspect,
  }).start()

  expect(failing.getSnapshot().status).toBe("error")
  restored.stop()
  saved.stop()

  expect([...types].toSorted()).toEqual(
    expect.arrayContaining([
      "action",
      "completed",
      "emit",
      "error",
      "forbidden",
      "no-transition",
      "raise",
      "restored",
      "service-error",
      "service-settle",
      "service-start",
      "service-stop",
      "timer-cancel",
      "timer-fire",
      "timer-start",
      "transition-conflict",
    ]),
  )
  expect(reports).toHaveLength(1)
})
