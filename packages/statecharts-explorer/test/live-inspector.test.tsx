// @vitest-environment jsdom
import {
  assign,
  createActor,
  createMachine,
  event,
  setup,
} from "@relayweave/statecharts"
import { installFlowLayout } from "@relayweave/vitest-config/dom"
import { act, cleanup, fireEvent, render, within } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { ActorInspector } from "../src/ui/live/actor-inspector.js"
import { createInspectionRecorder } from "../src/ui/live/recorder.js"
import { createTestRuntime } from "./support/runtime.js"

beforeEach(installFlowLayout)
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const job = setup<{ context: { ready: boolean } }>()({
  events: { START: event(), READY: event(), FINISH: event() },
}).createMachine({
  id: "job",
  initial: "idle",
  context: { ready: false },
  states: {
    idle: {
      on: {
        START: { guard: ({ context }) => context.ready, target: "running" },
        READY: { actions: assign({ ready: true }) },
      },
    },
    running: { on: { FINISH: "done" } },
    done: { type: "final" },
  },
})

const graph = job.getGraph()

/** Keys of the states React Flow currently draws as active. */
function activeStates(container: HTMLElement): string[] {
  return [
    ...container.querySelectorAll(
      ".rw-state.is-active .rw-state-heading strong",
    ),
  ].map((heading) => heading.textContent ?? "")
}

it("highlights the active configuration as the actor receives events", async () => {
  const runtime = createTestRuntime()
  const recorder = createInspectionRecorder()
  const machine = createMachine({
    id: "flow",
    initial: "idle",
    states: {
      idle: { on: { START: "running" } },
      running: { on: { FINISH: "done" } },
      done: { type: "final" },
    },
  })
  const actor = createActor(machine, { inspect: recorder.inspect }).start()
  const view = render(
    runtime.provide(
      <ActorInspector
        actor={actor}
        graph={machine.getGraph()}
        recorder={recorder}
      />,
    ),
  )

  await runtime.settle()
  expect(activeStates(view.container)).toContain("idle")
  expect(activeStates(view.container)).not.toContain("running")

  await act(async () => actor.send({ type: "START" }))
  expect(activeStates(view.container)).toContain("running")
  expect(activeStates(view.container)).not.toContain("idle")
  expect(view.getByRole("status").textContent).toContain("running")
  // The edge the actor just took is the highlighted one.
  expect(
    [
      ...view.container.querySelectorAll(".rw-transition-label.is-highlighted"),
    ].map((label) => label.textContent),
  ).toEqual(["START"])

  await act(async () => actor.send({ type: "FINISH" }))
  expect(activeStates(view.container)).toContain("done")
  expect(activeStates(view.container)).not.toContain("running")
  expect(view.container.querySelector(".rw-status")?.textContent).toBe("done")
  actor.stop()
})

it("is read-only unless events are passed, and then only offers what the snapshot can accept", async () => {
  const runtime = createTestRuntime()
  const actor = createActor(job).start()
  const send = vi.spyOn(actor, "send")
  const view = render(
    runtime.provide(<ActorInspector actor={actor} graph={graph} />),
  )

  await runtime.settle()
  expect(view.queryByRole("group", { name: "Send event" })).toBeNull()
  expect(send).not.toHaveBeenCalled()
  view.unmount()

  const interactive = render(
    runtime.provide(
      <ActorInspector
        actor={actor}
        graph={graph}
        events={[{ type: "START" }, { type: "FINISH" }, { type: "READY" }]}
      />,
    ),
  )

  await runtime.settle()
  const controls = within(
    interactive.getByRole("group", { name: "Send event" }),
  )
  const button = (name: string) =>
    controls.getByRole("button", { name }) as HTMLButtonElement

  // The START guard rejects while `ready` is false, and FINISH is not handled in idle.
  expect(button("START").disabled).toBe(true)
  expect(button("FINISH").disabled).toBe(true)
  expect(button("READY").disabled).toBe(false)

  fireEvent.click(button("READY"))
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: "READY" })
  expect(button("START").disabled).toBe(false)
  actor.stop()
  await act(async () => {})
  expect(button("READY").disabled).toBe(true)
})

it("lists guard evidence and the transition taken from the recorder", async () => {
  const runtime = createTestRuntime()
  const recorder = createInspectionRecorder()
  const machine = setup<{ context: { open: boolean } }>()({
    events: { PUSH: event() },
  }).createMachine({
    id: "gate",
    initial: "closed",
    context: { open: false },
    states: {
      closed: {
        on: {
          PUSH: [
            { guard: ({ context }) => context.open, target: "opened" },
            { target: "closed", actions: [] },
          ],
        },
      },
      opened: {},
    },
  })
  const actor = createActor(machine, { inspect: recorder.inspect }).start()
  const view = render(
    runtime.provide(
      <ActorInspector
        actor={actor}
        graph={machine.getGraph()}
        recorder={recorder}
      />,
    ),
  )

  await runtime.settle()
  expect(view.getByText(/^No decisions recorded yet\./)).toBeTruthy()

  await act(async () => actor.send({ type: "PUSH" }))
  const items = [
    ...view.getByRole("list", { name: "Recent inspection records" }).children,
  ]

  // Newest first: the fallback transition won after the guard rejected.
  expect(items.map((item) => item.getAttribute("data-type"))).toEqual([
    "transition",
    "guard",
    "event",
  ])
  expect(items[1]?.textContent).toContain("guard rejected")
  actor.stop()
})

it("shows how many records the bound has dropped", async () => {
  const runtime = createTestRuntime()
  const recorder = createInspectionRecorder({ limit: 4 })
  const actor = createActor(job, { inspect: recorder.inspect }).start()
  const view = render(
    runtime.provide(
      <ActorInspector actor={actor} graph={graph} recorder={recorder} />,
    ),
  )

  await runtime.settle()
  await act(async () => {
    for (let count = 0; count < 3; count += 1) actor.send({ type: "READY" })
  })

  const { records, dropped } = recorder.getLog()

  expect(records).toHaveLength(4)
  expect(dropped).toBeGreaterThan(0)
  expect(
    view.container.querySelector(".rw-records-head span")?.textContent,
  ).toBe(`4 kept · ${dropped} dropped`)
  fireEvent.click(view.getByRole("button", { name: "Clear" }))
  expect(recorder.getLog().records).toEqual([])
  actor.stop()
})

it("hides context unless asked", async () => {
  const runtime = createTestRuntime()
  const actor = createActor(job).start()
  const hidden = render(
    runtime.provide(<ActorInspector actor={actor} graph={graph} />),
  )

  await runtime.settle()
  expect(hidden.queryByLabelText("Context")).toBeNull()
  hidden.unmount()
  const shown = render(
    runtime.provide(<ActorInspector actor={actor} graph={graph} showContext />),
  )

  await runtime.settle()
  expect(shown.getByLabelText("Context").textContent).toContain(
    '"ready": false',
  )
  actor.stop()
})

const rows = (view: ReturnType<typeof render>) =>
  [
    ...view.getByRole("list", { name: "Recent inspection records" }).children,
  ].map((row) => row.getAttribute("data-type"))

it('lists every record kind with its raw ids when records is "all"', async () => {
  const runtime = createTestRuntime()
  const recorder = createInspectionRecorder()
  const actor = createActor(job, { inspect: recorder.inspect }).start()
  const view = render(
    runtime.provide(
      <ActorInspector
        actor={actor}
        graph={graph}
        recorder={recorder}
        records="all"
        recent={50}
      />,
    ),
  )

  await runtime.settle()
  await act(async () => actor.send({ type: "START" }))
  const types = rows(view)

  // The default listing hides these; the full one shows them with the ids the runtime recorded.
  expect(types).toEqual(expect.arrayContaining(["guard", "no-transition"]))
  expect(types).toContain("snapshot")
  expect(types).toContain("entry")
  const entry = recorder
    .getLog()
    .records.find((record) => record.type === "entry")!
  const entryRow = view
    .getByRole("list", { name: "Recent inspection records" })
    .querySelector(`[data-type="entry"]`)!

  expect(entryRow.textContent).toContain(entry.nodeId)
  const guard = [
    ...view.getByRole("list", { name: "Recent inspection records" }).children,
  ].find((row) => row.getAttribute("data-type") === "guard")!

  expect(guard.textContent).toContain("guard rejected")
  expect(guard.textContent).toContain(
    recorder.getLog().records.find((record) => record.type === "guard")!
      .transitionId,
  )
  view.unmount()

  const decisions = render(
    runtime.provide(
      <ActorInspector
        actor={actor}
        graph={graph}
        recorder={recorder}
        recent={50}
      />,
    ),
  )

  await runtime.settle()
  expect(rows(decisions)).not.toContain("snapshot")
  expect(rows(decisions)).not.toContain("entry")
  actor.stop()
})
