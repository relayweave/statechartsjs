import { expect, it } from "vitest"
import { createMachine } from "@relayweave/statecharts"
import {
  createExplorerProject,
  highlightLines,
  locateState,
  locateTransition,
  type MachineSource,
} from "../src/index.js"

const machine = createMachine({
  id: "upload",
  initial: "idle",
  states: {
    idle: { on: { PICK: "uploading" } },
    uploading: {
      initial: "sending",
      states: {
        sending: {
          on: { PROGRESS: "sending", DONE: "finished" },
          after: { 5000: "stalled" },
        },
        stalled: { on: { RETRY: "sending" } },
        finished: { type: "final" },
      },
    },
  },
  on: { CANCEL: ".idle" },
})
const text = `import { createMachine } from "@relayweave/statecharts"

// An upload with a stall timer.
export const uploadMachine = createMachine({
  id: "upload",
  initial: "idle",
  states: {
    idle: { on: { PICK: "uploading" } },
    uploading: {
      initial: "sending",
      states: {
        sending: {
          on: {
            PROGRESS: "sending", // keep going
            DONE: "finished",
          },
          after: { 5000: "stalled" },
        },
        stalled: { on: { RETRY: "sending" } },
        finished: { type: "final" },
      },
    },
  },
  on: { CANCEL: ".idle" },
})
`
const source: MachineSource = { file: "upload.machine.ts", text, line: 4 }
const graph = machine.getGraph()
const node = (key: string) => graph.nodes.find((item) => item.key === key)!
const edge = (event: string) =>
  graph.edges.find((item) => item.event === event)!

it("finds a nested state's definition lines inside the machine config", () => {
  expect(locateState(source, graph, node("idle").id)).toEqual({
    start: 8,
    end: 8,
  })
  expect(locateState(source, graph, node("sending").id)).toEqual({
    start: 12,
    end: 18,
  })
  expect(locateState(source, graph, node("finished").id)).toEqual({
    start: 20,
    end: 20,
  })
})

it("finds a transition by its event, delay or root handler and falls back to the state", () => {
  expect(locateTransition(source, graph, edge("PROGRESS").id)).toEqual({
    start: 14,
    end: 14,
  })
  expect(locateTransition(source, graph, edge("DONE").id)).toEqual({
    start: 15,
    end: 15,
  })
  const delayed = graph.edges.find((item) => item.kind === "after")!

  expect(locateTransition(source, graph, delayed.id)).toEqual({
    start: 17,
    end: 17,
  })
  expect(locateTransition(source, graph, edge("CANCEL").id)).toEqual({
    start: 24,
    end: 24,
  })
})

it("falls back to the machine start when the definition cannot be located", () => {
  const opaque: MachineSource = {
    file: "x.ts",
    text: "export const uploadMachine = build()\n",
    line: 1,
  }

  expect(locateState(opaque, graph, node("sending").id)).toEqual({
    start: 1,
    end: 1,
  })
  expect(locateTransition(opaque, graph, edge("DONE").id)).toEqual({
    start: 1,
    end: 1,
  })
  expect(locateState(source, graph, graph.id)).toEqual({ start: 4, end: 4 })
})

it("highlights strings, comments and keywords without losing a character", () => {
  const lines = highlightLines(text)

  expect(lines).toHaveLength(text.split("\n").length)
  expect(
    lines.map((line) => line.map((token) => token.text).join("")).join("\n"),
  ).toBe(text)
  expect(lines[0]!.map((token) => token.kind)).toContain("keyword")
  expect(lines[0]!.find((token) => token.kind === "string")?.text).toBe(
    '"@relayweave/statecharts"',
  )
  expect(lines[2]![0]!.kind).toBe("comment")
})

it("serves a catalogued machine's source with its export line", () => {
  const project = createExplorerProject(
    [
      {
        file: "upload.machine.ts",
        dir: "",
        kind: "machine",
        source: text,
        exports: { uploadMachine: machine },
      },
    ],
    { root: "./src", pattern: "**/*.machine.ts" },
  )

  expect(project.source("upload")).toEqual({
    file: "upload.machine.ts",
    text,
    line: 4,
  })
  expect(project.source("../../etc/passwd")).toBeUndefined()
})
