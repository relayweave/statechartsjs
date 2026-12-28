import { createMachine } from "@relayweave/statecharts"
import { expect, it } from "vitest"
import { layoutGraph } from "../src/ui/graph-layout.js"

function overlaps(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  )
}

it("lays out a real hierarchical parallel machine with contained states and orthogonal reachable routes", async () => {
  const machine = createMachine({
    id: "geometry",
    initial: "work",
    states: {
      work: {
        type: "parallel",
        states: {
          left: {
            initial: "idle",
            states: {
              idle: {
                on: {
                  START: "running",
                  STAY: "idle",
                  LOCAL: undefined,
                },
              },
              running: {
                on: { RETURN: "idle", REFRESH: {} },
              },
              done: { type: "final" },
            },
          },
          right: {
            initial: "waiting",
            states: {
              waiting: { on: { FINISH: "done" } },
              done: { type: "final" },
            },
          },
        },
        on: { RESET: "outside", DESCEND: ".left.idle" },
      },
      outside: { on: { REENTER: "work" } },
    },
  })
  const graph = machine.getGraph()
  const layout = await layoutGraph(graph)
  const states = new Map(layout.nodes.map((state) => [state.id, state]))

  expect(layout.nodes.map((state) => state.id)).toContain(graph.id)
  expect(states.get(graph.id)?.position).toEqual({ x: 0, y: 0 })
  expect(layout.nodes).toHaveLength(graph.nodes.length)

  for (const state of layout.nodes) {
    expect(state.width).toBeGreaterThanOrEqual(240)
    expect(state.height).toBeGreaterThan(72)
  }

  for (const state of layout.nodes.filter(
    (node) => node.parentId !== undefined,
  )) {
    const parent = states.get(state.parentId!)

    expect(parent).toBeDefined()
    expect(state.position.x).toBeGreaterThanOrEqual(0)
    expect(state.position.y).toBeGreaterThanOrEqual(0)
    expect(state.position.x + state.width).toBeLessThanOrEqual(parent!.width)
    expect(state.position.y + state.height).toBeLessThanOrEqual(parent!.height)
    expect(state.absolute).toEqual({
      x: parent!.absolute.x + state.position.x,
      y: parent!.absolute.y + state.position.y,
    })
  }

  const inline = layout.nodes.flatMap((state) => state.inlineTransitions)

  expect(inline.map((edge) => edge.id)).toContain(
    graph.edges.find((edge) => edge.event === "LOCAL")?.id,
  )
  expect(inline.map((edge) => edge.id)).toContain(
    graph.edges.find((edge) => edge.event === "DESCEND")?.id,
  )
  expect(inline.map((edge) => edge.id)).toContain(
    graph.edges.find((edge) => edge.event === "REFRESH")?.id,
  )
  expect(layout.edges.length).toBeGreaterThan(0)
  expect(layout.edges.map((route) => route.id)).toHaveLength(
    new Set(layout.edges.map((route) => route.id)).size,
  )
  expect(layout.edges.some((route) => route.transition.event === "STAY")).toBe(
    true,
  )
  expect(layout.edges.some((route) => route.transition.event === "RESET")).toBe(
    true,
  )
  expect(
    layout.edges.some((route) => route.transition.event === "REENTER"),
  ).toBe(true)

  for (const route of layout.edges) {
    expect(states.has(route.sourceId)).toBe(true)
    expect(states.has(route.targetId)).toBe(true)
    const source = states.get(route.sourceId)!
    const target = states.get(route.targetId)!

    expect(
      source.ports.some(
        (port) => port.id === route.sourceHandle && port.type === "source",
      ),
    ).toBe(true)
    expect(
      target.ports.some(
        (port) => port.id === route.targetHandle && port.type === "target",
      ),
    ).toBe(true)
    const sourcePort = source.ports.find(
      (port) => port.id === route.sourceHandle,
    )!
    const targetPort = target.ports.find(
      (port) => port.id === route.targetHandle,
    )!

    expect(route.points[0]).toEqual({
      x: source.absolute.x + sourcePort.x,
      y: source.absolute.y + sourcePort.y,
    })
    expect(route.points.at(-1)).toEqual({
      x: target.absolute.x + targetPort.x,
      y: target.absolute.y + targetPort.y,
    })
    expect(route.points.length).toBeGreaterThanOrEqual(2)

    for (let index = 1; index < route.points.length; index += 1) {
      const previous = route.points[index - 1]!
      const current = route.points[index]!

      expect(previous.x === current.x || previous.y === current.y).toBe(true)
    }
  }

  for (const label of layout.edges.flatMap((route) =>
    route.label ? [route.label] : [],
  )) {
    expect(label.width).toBeGreaterThanOrEqual(96)
    expect(label.height).toBeGreaterThanOrEqual(44)

    for (const state of layout.nodes) {
      const container = layout.nodes.some(
        (child) => child.parentId === state.id,
      )

      expect(
        overlaps(label, {
          ...state.absolute,
          width: state.width,
          height: container ? state.headerHeight : state.height,
        }),
      ).toBe(false)
    }
  }
})

it("accounts for every real graph transition, routing each multi-target target separately", async () => {
  const machine = createMachine({
    id: "multi",
    initial: "work",
    states: {
      work: {
        type: "parallel",
        states: {
          left: {
            initial: "active",
            states: {
              active: {
                id: "active",
                on: {
                  COMPLETE: { target: ["#finished", "#archived"] },
                  KEEP: {},
                  BLOCK: undefined,
                },
              },
              finished: { id: "finished", type: "final" },
            },
          },
          right: {
            initial: "waiting",
            states: {
              waiting: {},
              archived: { id: "archived", type: "final" },
            },
          },
        },
      },
    },
  })
  const graph = machine.getGraph()
  const layout = await layoutGraph(graph)
  const accounted = [
    ...layout.nodes.flatMap((state) => state.inlineTransitions),
    ...new Map(
      layout.edges.map((route) => [route.transition.id, route.transition]),
    ).values(),
  ]

  expect(new Set(accounted.map((edge) => edge.id))).toEqual(
    new Set(graph.edges.map((edge) => edge.id)),
  )
  const multi = graph.edges.find((edge) => edge.event === "COMPLETE")!
  const routes = layout.edges.filter(
    (route) => route.transition.id === multi.id,
  )

  expect(routes.map((route) => [route.targetIndex, route.targetId])).toEqual([
    [0, "finished"],
    [1, "archived"],
  ])
  expect(routes[0]?.label).toBeDefined()
  expect(routes[1]?.label).toBeUndefined()
  expect(
    layout.nodes
      .find((state) => state.id === "active")
      ?.inlineTransitions.map((edge) => edge.id),
  ).toContain(graph.edges.find((edge) => edge.event === "KEEP")?.id)
  expect(
    layout.nodes
      .find((state) => state.id === "active")
      ?.inlineTransitions.map((edge) => edge.id),
  ).toContain(graph.edges.find((edge) => edge.event === "BLOCK")?.id)
})

it("keeps imported raw graph IDs separate from ELK's private identifiers", async () => {
  const sdkGraph = createMachine({
    id: "imported",
    initial: "before",
    states: {
      before: { on: { NEXT: "after" } },
      after: { on: { BACK: "before" } },
    },
  }).getGraph()
  const ids = new Map(
    sdkGraph.nodes.map((node, index) => [
      node.id,
      `relayweave-private-${index}`,
    ]),
  )
  const graph = {
    ...sdkGraph,
    id: ids.get(sdkGraph.id)!,
    nodes: sdkGraph.nodes.map((node) => ({
      ...node,
      id: ids.get(node.id)!,
      ...(node.parent === undefined ? {} : { parent: ids.get(node.parent)! }),
      ...(node.historyTarget === undefined
        ? {}
        : { historyTarget: ids.get(node.historyTarget)! }),
    })),
    edges: sdkGraph.edges.map((edge, index) => ({
      ...edge,
      id: `relayweave-private-${index}`,
      source: ids.get(edge.source)!,
      targets: edge.targets.map((target) => ids.get(target)!),
    })),
  }
  const layout = await layoutGraph(graph)

  expect(layout.nodes.map((state) => state.id)).toEqual(
    graph.nodes.map((node) => node.id),
  )
  expect(layout.edges.map((route) => route.transition.id)).toEqual(
    graph.edges.map((edge) => edge.id),
  )
  expect(
    layout.edges.every(
      (route) =>
        route.sourceId.startsWith("relayweave-private-") &&
        route.targetId.startsWith("relayweave-private-"),
    ),
  ).toBe(true)
})
it("sizes explorer nodes for their labels and routes no targetless handlers", async () => {
  const graph = createMachine({
    id: "explorer-layout",
    initial: "a state with a very long label that clips",
    states: {
      "a state with a very long label that clips": {
        on: { STAY: undefined, NEXT: "done" },
      },
      done: { type: "final" },
    },
  }).getGraph()
  const layout = await layoutGraph(graph, { nodeSizing: "explorer" })
  const state = layout.nodes.find((node) =>
    node.node.key.startsWith("a state"),
  )!

  expect(state.width).toBeLessThan(300)
  expect(state.width).toBeGreaterThan(136)
  expect(state.height).toBeLessThan(100)
  expect(layout.edges.map((edge) => edge.transition.event)).not.toContain(
    "STAY",
  )
})
