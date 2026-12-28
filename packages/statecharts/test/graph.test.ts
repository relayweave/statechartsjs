import { expect, it } from "vitest"
import {
  assign,
  createActor,
  createMachine,
  fromPromise,
  parseGraph,
  setup,
} from "../src/index.js"
import type { EventObject, InspectionEvent } from "../src/index.js"

it("exports ordered conditions, forbidden/targetless handlers and timed/service/history descriptors faithfully", () => {
  const model = setup({
    types: {} as { context: { ready: boolean }; events: EventObject },
    delays: { deadline: 10 },
  }).createMachine({
    id: "graph.v2",
    context: { ready: false },
    initial: "editing",
    on: { "*": {} },
    states: {
      editing: {
        on: {
          BLOCKED: undefined,
          EDIT: { actions: assign({ ready: false }) },
          NEXT: [
            { guard: ({ context }) => context.ready, target: "saved" },
            { target: "waiting" },
          ],
        },
      },
      waiting: {
        invoke: {
          id: "fetch",
          src: fromPromise(() => "loaded"),
          onDone: "saved",
          onError: "editing",
        },
        after: { deadline: "editing" },
      },
      saved: {
        initial: "done",
        onDone: "editing",
        states: {
          done: { type: "final" },
          memory: { type: "history", target: "done" },
        },
      },
      choice: { always: "editing" },
    },
  })
  const graph = parseGraph(
    JSON.parse(JSON.stringify(model.getGraph())) as unknown,
  )

  expect(graph.edges.find((edge) => edge.event === "BLOCKED")).toMatchObject({
    forbidden: true,
    targets: [],
    actions: [],
  })
  expect(graph.edges.find((edge) => edge.event === "EDIT")).toMatchObject({
    forbidden: false,
    targets: [],
    actions: ["relayweave.assign"],
  })
  expect(
    graph.edges
      .filter((edge) => edge.event === "NEXT")
      .map((edge) => [edge.order, edge.guard, edge.targets]),
  ).toEqual([
    [0, "guard", ["graph.v2.saved"]],
    [1, undefined, ["graph.v2.waiting"]],
  ])
  expect(graph.edges.find((edge) => edge.kind === "after")).toMatchObject({
    delay: "deadline",
    source: "graph.v2.waiting",
  })
  expect(graph.edges.find((edge) => edge.kind === "error")).toMatchObject({
    invocationId: "fetch",
    event: "relayweave.error.actor.fetch",
  })
  expect(graph.nodes.find((node) => node.type === "history")).toMatchObject({
    historyTarget: "graph.v2.saved.done",
  })
  expect(
    graph.edges
      .filter((edge) => edge.kind === "done")
      .map((edge) => edge.invocationId),
  ).toEqual(["fetch", undefined])
  expect(graph.edges.find((edge) => edge.kind === "always")?.targets).toEqual([
    "graph.v2.editing",
  ])
})

it("records actual ordered guard selection without re-evaluating it for graph inspection", () => {
  let evaluations = 0
  const traces: InspectionEvent[] = []
  const model = createMachine({
    initial: "editing",
    states: {
      editing: {
        on: {
          NEXT: [
            {
              guard: () => {
                evaluations++

                return false
              },
              target: "rejected",
            },
            { target: "selected" },
          ],
        },
      },
      rejected: {},
      selected: {},
    },
  })
  const actor = createActor(model, {
    inspect: (event) => traces.push(event),
  }).start()

  actor.send({ type: "NEXT" })
  const alternatives = model
    .getGraph()
    .edges.filter((edge) => edge.event === "NEXT")

  expect(evaluations).toBe(1)
  expect(actor.getSnapshot().value).toBe("selected")
  expect(
    traces
      .filter((event) => event.type === "guard")
      .map((event) => [event.transitionId, event.result]),
  ).toEqual([[alternatives[0]?.id, false]])
  expect(
    traces
      .filter((event) => event.type === "transition")
      .map((event) => event.transitionId),
  ).toEqual([alternatives[1]?.id])
  actor.stop()
})

it("reports explicit forbidden handling alongside another parallel region's actual transition", () => {
  const traces: InspectionEvent[] = []
  const actor = createActor(
    createMachine({
      type: "parallel",
      states: {
        blocked: { on: { GO: undefined } },
        moving: {
          initial: "one",
          states: { one: { on: { GO: "two" } }, two: {} },
        },
      },
    }),
    { inspect: (event) => traces.push(event) },
  ).start()

  actor.send({ type: "GO" })
  expect(actor.getSnapshot().value).toEqual({ blocked: {}, moving: "two" })
  expect(
    traces
      .filter((event) => event.type === "forbidden")
      .map((event) => event.nodeId),
  ).toEqual(["machine.blocked"])
  expect(
    traces
      .filter((event) => event.type === "transition")
      .map((event) => event.nodeId),
  ).toEqual(["machine.moving.one"])
  actor.stop()
})

it("distinguishes a passing guard from a transition lost to an exit-set conflict", () => {
  let guards = 0
  const traces: InspectionEvent[] = []
  const model = createMachine({
    initial: "work",
    states: {
      work: {
        type: "parallel",
        states: {
          first: {
            on: {
              GO: {
                target: "#finished",
                guard: () => {
                  guards++

                  return true
                },
              },
            },
          },
          second: {
            on: {
              GO: {
                target: "#other",
                guard: () => {
                  guards++

                  return true
                },
              },
            },
          },
        },
      },
      finished: { id: "finished" },
      other: { id: "other" },
    },
  })
  const actor = createActor(model, {
    inspect: (event) => traces.push(event),
  }).start()

  actor.send({ type: "GO" })
  expect(actor.getSnapshot().value).toBe("finished")
  expect(guards).toBe(2)
  const edges = model.getGraph().edges.filter((edge) => edge.event === "GO")

  expect(
    traces
      .filter((event) => event.type === "transition-conflict")
      .map((event) => [event.transitionId, event.detail]),
  ).toEqual([
    [edges[1]?.id, { winner: edges[0]?.id, reason: "overlapping exit sets" }],
  ])
  expect(
    traces
      .filter((event) => event.type === "transition")
      .map((event) => event.transitionId),
  ).toEqual([edges[0]?.id])
  actor.stop()
})

it("rejects ambiguous imported conditions rather than silently changing their graph meaning", () => {
  const graph = createMachine({
    initial: "a",
    states: {
      a: { on: { GO: [{ guard: () => false, target: "b" }, "b"] } },
      b: {},
    },
  }).getGraph()
  const invalid = [
    { value: { ...graph, version: 1 }, error: /graph.version/ },
    {
      value: {
        ...graph,
        edges: graph.edges.map((edge, index) =>
          index === 1 ? { ...edge, order: 0 } : edge,
        ),
      },
      error: /order/,
    },
    {
      value: {
        ...graph,
        edges: graph.edges.map((edge) => ({ ...edge, forbidden: true })),
      },
      error: /forbidden/,
    },
    {
      value: {
        ...graph,
        edges: graph.edges.map((edge) => ({ ...edge, delay: 10 })),
      },
      error: /delay/,
    },
    {
      value: {
        ...graph,
        nodes: graph.nodes.map((node) =>
          node.parent === undefined ? { ...node, history: "deep" } : node,
        ),
      },
      error: /history/,
    },
    { value: { ...graph, executable: "eval me" }, error: /unsupported field/ },
  ]

  for (const item of invalid)
    expect(() => parseGraph(item.value)).toThrow(item.error)
})

it("rejects ancestor/descendant multi-targets and cyclic history defaults during compilation", () => {
  expect(() =>
    createMachine({
      type: "parallel",
      states: { left: {}, right: {} },
      on: { GO: { target: ["#machine", ".left"] } },
    }),
  ).toThrow(/distinct parallel regions/)
  expect(() =>
    createMachine({
      initial: "a",
      states: {
        a: {},
        h1: { type: "history", target: "h2" },
        h2: { type: "history", target: "h1" },
      },
    }),
  ).toThrow(/history.*cycle|cyclic history/i)
})
