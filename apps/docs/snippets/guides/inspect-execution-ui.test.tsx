// @vitest-environment jsdom
import {
  ExplorerRuntimeContext,
  layoutGraph,
  type ExplorerRuntime,
} from "@relayweave/statecharts-explorer/ui"
import { installFlowLayout } from "@relayweave/vitest-config/dom"
import { act, cleanup, fireEvent, render, within } from "@testing-library/react"
import type { ReactElement } from "react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import {
  AccountInspector,
  ReadOnlyAccountInspector,
  createAccountRecorder,
} from "./inspect-execution-ui"

const pending: Promise<unknown>[] = []
const runtime: ExplorerRuntime = {
  frames: undefined,
  // jsdom loads no stylesheet, which the canvas would otherwise warn about.
  warn: () => {},
  layout: (graph, options) => {
    const layout = layoutGraph(graph, options)

    pending.push(layout)

    return layout
  },
}

/** Waits for every layout the inspector requested, inside `act`. */
async function laidOut(): Promise<void> {
  await act(async () => {
    while (pending.length > 0) await Promise.all(pending.splice(0))
  })
}

const provide = (element: ReactElement) => (
  <ExplorerRuntimeContext.Provider value={runtime}>
    {element}
  </ExplorerRuntimeContext.Provider>
)

/** Keys of the states drawn as active. */
const activeStates = (container: HTMLElement) =>
  [
    ...container.querySelectorAll(
      ".rw-state.is-active .rw-state-heading strong",
    ),
  ].map((heading) => heading.textContent)

beforeEach(installFlowLayout)
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test("the embedded inspector follows the actor and offers only events it can accept", async () => {
  const recorder = createAccountRecorder()
  const view = render(provide(<AccountInspector recorder={recorder} />))

  await laidOut()
  expect(activeStates(view.container)).toContain("editing")

  const controls = within(view.getByRole("group", { name: "Send event" }))
  const submit = controls.getByRole("button", {
    name: "SUBMIT",
  }) as HTMLButtonElement

  // The guard needs an email, so `snapshot.can` is false until EDIT runs.
  expect(submit.disabled).toBe(true)
  fireEvent.click(controls.getByRole("button", { name: "EDIT" }))
  expect(submit.disabled).toBe(false)
  fireEvent.click(submit)
  expect(activeStates(view.container)).toContain("submitted")
  expect(activeStates(view.container)).not.toContain("editing")
  expect(view.getByRole("status").textContent).toContain("submitted")
})

test("the recorder keeps event types and no payloads", async () => {
  const recorder = createAccountRecorder()

  const view = render(provide(<AccountInspector recorder={recorder} />))

  await laidOut()
  fireEvent.click(
    within(view.getByRole("group", { name: "Send event" })).getByRole(
      "button",
      {
        name: "EDIT",
      },
    ),
  )
  const { records } = recorder.getLog()

  expect(recorder.limit).toBe(100)
  expect(records.find((record) => record.type === "transition")).toBeDefined()
  expect(records.some((record) => record.event?.type === "EDIT")).toBe(true)
  expect(JSON.stringify(records)).not.toContain("ada@example.com")
})

test("without events the inspector only watches", async () => {
  const recorder = createAccountRecorder()
  const view = render(provide(<ReadOnlyAccountInspector recorder={recorder} />))

  await laidOut()
  expect(view.queryByRole("group", { name: "Send event" })).toBeNull()
  expect(activeStates(view.container)).toContain("editing")
  expect(
    recorder.getLog().records.filter((record) => record.type === "event"),
  ).toEqual([])
})
