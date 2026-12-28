// @vitest-environment jsdom
import { createActor, createMachine } from "@relayweave/statecharts"
import { installFlowLayout } from "@relayweave/vitest-config/dom"
import { cleanup, fireEvent, render } from "@testing-library/react"
import { useState } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { StatechartCanvas } from "../src/ui/live/statechart-canvas.js"
import type { GraphSelection } from "../src/ui/live/types.js"
import { createTestRuntime } from "./support/runtime.js"

beforeEach(installFlowLayout)
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it("selects scoped and forbidden rules instead of their container without executing them", async () => {
  const runtime = createTestRuntime()
  let guards = 0
  let writes = 0
  const machine = createMachine({
    id: "handler-chart",
    initial: "idle",
    on: {
      RESET: {
        target: ".idle",
        guard: () => {
          guards += 1

          return true
        },
        actions: () => {
          writes += 1
        },
      },
      BLOCK: undefined,
      FIRST_EXTRA: {},
      LAST_EXTRA: {},
    },
    states: { idle: {} },
  })
  const actor = createActor(machine).start()
  const graph = machine.getGraph()

  function Harness() {
    const [selected, onSelect] = useState<GraphSelection | null>(null)

    return (
      <StatechartCanvas
        graph={graph}
        active={actor.getSnapshot().active}
        selected={selected}
        onSelect={onSelect}
      />
    )
  }

  try {
    const view = render(runtime.provide(<Harness />))

    await runtime.settle()

    const heading = () =>
      view.container.querySelector(".rw-details header strong")?.textContent

    fireEvent.click(view.getByRole("button", { name: /HANDLER RESET/ }))
    expect(heading()).toBe("RESET")
    const details = view.container.querySelector(".rw-details")?.textContent

    expect(details).toContain("Graph IDhandler-chart · RESET · event · 0")
    expect(details).not.toContain('["handler-chart"')
    fireEvent.click(view.getByRole("button", { name: /FORBID BLOCK/ }))
    expect(heading()).toBe("BLOCK")
    fireEvent.click(view.getByRole("button", { name: /more · select state/ }))
    fireEvent.click(
      view.getByRole("button", { name: /Select transition LAST_EXTRA/ }),
    )
    expect(heading()).toBe("LAST_EXTRA")
    expect(guards).toBe(0)
    expect(writes).toBe(0)
    expect(actor.getSnapshot().matches("idle")).toBe(true)
  } finally {
    actor.stop()
  }
})

it("lays the graph out through the runtime it is given, once per graph", async () => {
  const runtime = createTestRuntime()
  const layout = vi.spyOn(runtime.runtime, "layout")
  const machine = createMachine({
    id: "once",
    initial: "a",
    states: { a: { on: { GO: "b" } }, b: {} },
  })
  const graph = machine.getGraph()
  const view = render(
    runtime.provide(
      <StatechartCanvas
        graph={graph}
        active={["once.a"]}
        selected={null}
        onSelect={() => {}}
      />,
    ),
  )

  await runtime.settle()
  view.rerender(
    runtime.provide(
      <StatechartCanvas
        graph={graph}
        active={["once.b"]}
        selected={null}
        onSelect={() => {}}
      />,
    ),
  )
  await runtime.settle()
  expect(layout).toHaveBeenCalledTimes(1)
})

it("sizes the canvas to the graph within fitHeight and keeps labels at minFitZoom", async () => {
  const runtime = createTestRuntime()
  const machine = createMachine({
    id: "sized",
    initial: "a",
    states: { a: { on: { GO: "b" } }, b: {} },
  })
  const bounds = { min: 100, max: 5_000 }
  const view = render(
    runtime.provide(
      <StatechartCanvas
        graph={machine.getGraph()}
        active={[]}
        selected={null}
        onSelect={() => {}}
        minFitZoom={0.8}
        maxZoom={1}
        fitHeight={bounds}
      />,
    ),
  )

  await runtime.settle()
  const canvas = view.container.querySelector<HTMLElement>(".rw-canvas")!
  const height = Number.parseFloat(
    canvas.style.getPropertyValue("--rw-canvas-height"),
  )

  // Within the bounds, and not the default 58vh clamp: it follows the laid-out graph.
  expect(height).toBeGreaterThan(bounds.min)
  expect(height).toBeLessThan(bounds.max)
  expect(canvas.style.getPropertyValue("--rw-canvas-min-height")).toBe("0px")
  expect(view.container.querySelector(".react-flow__attribution")).toBeNull()
})

it("reports one selection per click on a state, whichever part of it is clicked", async () => {
  const runtime = createTestRuntime()
  const machine = createMachine({
    id: "single",
    initial: "work",
    states: {
      work: { on: { PING: {}, GO: "done" } },
      done: {},
    },
  })
  const selections: (GraphSelection | null)[] = []
  const view = render(
    runtime.provide(
      <StatechartCanvas
        graph={machine.getGraph()}
        active={[]}
        selected={null}
        onSelect={(selection) => selections.push(selection)}
      />,
    ),
  )

  await runtime.settle()
  const work = machine.getGraph().nodes.find((node) => node.key === "work")!

  fireEvent.click(view.getByRole("button", { name: /Select .* state work/ }))
  expect(selections).toEqual([{ type: "node", id: work.id }])
  // A transition row selects the transition, not its state, and only once.
  selections.length = 0
  fireEvent.click(view.getByRole("button", { name: /HANDLER PING/ }))
  expect(selections).toEqual([
    {
      type: "edge",
      id: machine.getGraph().edges.find((edge) => edge.event === "PING")!.id,
    },
  ])
})
