// @vitest-environment jsdom
import { createMachine } from "@relayweave/statecharts"
import { installFlowLayout } from "@relayweave/vitest-config/dom"
import { cleanup, render } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { StatechartCanvas } from "../src/ui/live/statechart-canvas.js"
import { canvasProblem } from "../src/ui/live/diagnostics.js"
import { createTestRuntime } from "./support/runtime.js"

beforeEach(installFlowLayout)
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const machine = createMachine({
  id: "door",
  initial: "closed",
  states: { closed: { on: { OPEN: "opened" } }, opened: {} },
})

function canvasRoot(styled: boolean, flowHeight?: number): HTMLElement {
  const root = document.createElement("div")

  document.body.append(root)

  if (styled) root.style.setProperty("--rw-bg", "#111820")

  if (flowHeight !== undefined) {
    const flow = document.createElement("div")

    flow.className = "react-flow"
    vi.spyOn(flow, "getBoundingClientRect").mockReturnValue({
      height: flowHeight,
    } as DOMRect)
    root.append(flow)
  }

  return root
}

it("names a missing stylesheet, then an empty container, and stays quiet for a healthy canvas", () => {
  expect(canvasProblem(canvasRoot(false, 300))).toContain("live.css")
  expect(canvasProblem(canvasRoot(true, 0))).toContain("no height")
  expect(canvasProblem(canvasRoot(true, 300))).toBeNull()
})

it("warns once through the runtime when the canvas is rendered without its stylesheet", async () => {
  const runtime = createTestRuntime()

  render(
    runtime.provide(
      <StatechartCanvas
        graph={machine.getGraph()}
        active={[]}
        selected={null}
        onSelect={() => {}}
      />,
    ),
  )
  await runtime.settle()

  expect(runtime.warnings).toHaveLength(1)
  expect(runtime.warnings[0]).toContain(
    "@relayweave/statecharts-explorer/ui/live.css",
  )
})
