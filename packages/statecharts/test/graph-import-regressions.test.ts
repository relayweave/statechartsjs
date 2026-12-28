import { expect, it } from "vitest"
import { parseGraph } from "../src/index.js"
import type { GraphModel, GraphNode } from "../src/index.js"

function node(
  id: string,
  key: string,
  type: GraphNode["type"],
  options: Partial<
    Pick<GraphNode, "parent" | "initial" | "history" | "historyTarget">
  > = {},
): GraphNode {
  return {
    id,
    key,
    type,
    ...options,
    tags: [],
    entry: [],
    exit: [],
    invokes: [],
  }
}

function graph(nodes: readonly GraphNode[]): GraphModel {
  return { version: 2, id: "root", nodes, edges: [] }
}

it("round-trips a valid explicit history-default chain", () => {
  const model = graph([
    node("root", "root", "compound", { initial: "leaf" }),
    node("root.leaf", "leaf", "atomic", { parent: "root" }),
    node("root.h1", "h1", "history", {
      parent: "root",
      history: "shallow",
      historyTarget: "root.h2",
    }),
    node("root.h2", "h2", "history", {
      parent: "root",
      history: "deep",
    }),
  ])

  expect(parseGraph(JSON.parse(JSON.stringify(model)) as unknown)).toEqual(
    model,
  )
})

it("rejects indirect history-default cycles with the resolution path", () => {
  const model = graph([
    node("root", "root", "compound", { initial: "leaf" }),
    node("root.leaf", "leaf", "atomic", { parent: "root" }),
    node("root.h1", "h1", "history", {
      parent: "root",
      history: "shallow",
      historyTarget: "root.h2",
    }),
    node("root.h2", "h2", "history", {
      parent: "root",
      history: "deep",
      historyTarget: "root.h1",
    }),
  ])

  expect(() => parseGraph(model)).toThrow(
    "graph.nodes.root.h1.historyTarget: history default cycle: root.h1 -> root.h2 -> root.h1",
  )
})

it("rejects cycles reached through implicit parent-initial history defaults", () => {
  const model = graph([
    node("root", "root", "compound", { initial: "h1" }),
    node("root.leaf", "leaf", "atomic", { parent: "root" }),
    node("root.h1", "h1", "history", {
      parent: "root",
      history: "shallow",
      historyTarget: "root.h2",
    }),
    node("root.h2", "h2", "history", {
      parent: "root",
      history: "deep",
    }),
  ])

  expect(() => parseGraph(model)).toThrow(
    "graph.nodes.root.h1.historyTarget: history default cycle: root.h1 -> root.h2 -> root.h1",
  )
})
