// @vitest-environment jsdom
import { createActor } from "@relayweave/statecharts"
import type { InspectionEvent } from "@relayweave/statecharts"
import {
  ActorInspector,
  ExplorerRuntimeContext,
  StatechartCanvas,
  createInspectionRecorder,
  describeDecision,
  layoutGraph,
  type ExplorerRuntime,
  type GraphSelection,
} from "@relayweave/statecharts-explorer/ui"
import { installFlowLayout } from "@relayweave/vitest-config/dom"
import { act, cleanup, fireEvent, render, within } from "@testing-library/react"
import type { ReactElement } from "react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { accountMachine } from "../guides/inspect-execution"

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
const graph = accountMachine.getGraph()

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

function record(sequence: number, extra: Partial<InspectionEvent> = {}) {
  return {
    version: 1,
    sequence,
    actorId: "a",
    type: "event",
    ...extra,
  } satisfies InspectionEvent
}

beforeEach(installFlowLayout)
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test("a recorder keeps 200 records unless told otherwise and counts the rest as dropped", () => {
  const recorder = createInspectionRecorder()

  expect(recorder.limit).toBe(200)

  for (let sequence = 1; sequence <= 250; sequence += 1)
    recorder.inspect(record(sequence))

  const { records, dropped } = recorder.getLog()

  expect(records).toHaveLength(200)
  expect(records[0]?.sequence).toBe(51)
  expect(dropped).toBe(50)
})

test("limit must be a positive integer", () => {
  expect(() => createInspectionRecorder({ limit: 0 })).toThrow(
    new RangeError(
      "Inspection recorder limit must be a positive integer, received 0.",
    ),
  )
})

test("redact runs before storage; null drops the record", () => {
  const recorder = createInspectionRecorder({
    redact: (item) =>
      item.type === "snapshot" ? null : { ...item, detail: "[redacted]" },
  })

  recorder.inspect(record(1, { detail: { email: "ada@example.com" } }))
  recorder.inspect(record(2, { type: "snapshot" }))
  expect(recorder.getLog().records).toEqual([
    record(1, { detail: "[redacted]" }),
  ])
})

test("retained snapshots hold only value, status and active", () => {
  const recorder = createInspectionRecorder()
  const actor = createActor(accountMachine, { inspect: recorder.inspect })

  actor.start()
  actor.send({ type: "EDIT", email: "ada@example.com" })
  const snapshots = recorder
    .getLog()
    .records.flatMap((item) => (item.snapshot ? [item.snapshot] : []))

  expect(snapshots.length).toBeGreaterThan(0)
  expect(
    snapshots.every(
      (snapshot) =>
        Object.keys(snapshot).toSorted().join() === "active,status,value",
    ),
  ).toBe(true)
  expect(JSON.stringify(snapshots)).not.toContain("ada@example.com")
  actor.stop()
})

test("the log is a new object after every change, and subscribers can leave", () => {
  const recorder = createInspectionRecorder()
  const notified: number[] = []
  const unsubscribe = recorder.subscribe(() =>
    notified.push(recorder.getLog().records.length),
  )
  const empty = recorder.getLog()

  recorder.inspect(record(1))
  expect(recorder.getLog()).not.toBe(empty)
  expect(recorder.getLog()).toBe(recorder.getLog())
  unsubscribe()
  recorder.inspect(record(2))
  expect(notified).toEqual([1])
  recorder.clear()
  expect(recorder.getLog()).toEqual({ records: [], dropped: 0 })
})

test("describeDecision reports what the records show for a transition", () => {
  const first = graph.edges.find((edge) => edge.event === "SUBMIT")

  expect(first).toBeDefined()
  expect(describeDecision(first!.id, [])).toBe("NOT OBSERVED")
  expect(
    describeDecision(first!.id, [
      record(1, { type: "guard", transitionId: first!.id, result: false }),
    ]),
  ).toBe("GUARD REJECTED")
  expect(
    describeDecision(first!.id, [
      record(1, { type: "guard", transitionId: first!.id, result: true }),
      record(2, { type: "transition", transitionId: first!.id }),
    ]),
  ).toBe("SELECTED")
})

test("an unstarted actor stays unstarted, nothing is sent without events, and hides context", async () => {
  const recorder = createInspectionRecorder()
  const actor = createActor(accountMachine, { inspect: recorder.inspect })
  const send = vi.spyOn(actor, "send")
  const view = render(
    provide(<ActorInspector actor={actor} graph={graph} recorder={recorder} />),
  )

  await laidOut()
  expect(view.queryByRole("group", { name: "Send event" })).toBeNull()
  expect(view.queryByLabelText("Context")).toBeNull()
  expect(send).not.toHaveBeenCalled()
  expect(recorder.getLog().records).toEqual([])
  view.unmount()

  const shown = render(
    provide(
      <ActorInspector
        actor={actor}
        graph={graph}
        events={[{ type: "SUBMIT" }]}
        showContext
      />,
    ),
  )

  await laidOut()
  expect(shown.getByLabelText("Context").textContent).toContain('"email": ""')
  // The actor was never started, so its snapshot cannot accept events.
  expect(
    (
      within(shown.getByRole("group", { name: "Send event" })).getByRole(
        "button",
        { name: "SUBMIT" },
      ) as HTMLButtonElement
    ).disabled,
  ).toBe(true)
})

test("the canvas reports selections and leaves them to the caller", async () => {
  const selections: (GraphSelection | null)[] = []
  const view = render(
    provide(
      <StatechartCanvas
        graph={graph}
        active={[]}
        selected={null}
        onSelect={(selection) => selections.push(selection)}
      />,
    ),
  )

  await laidOut()
  fireEvent.click(
    view.getByRole("button", { name: /Select .* state submitted/ }),
  )
  expect(selections.at(-1)).toEqual({
    type: "node",
    id: graph.nodes.find((node) => node.key === "submitted")!.id,
  })
  // Nothing is drawn as selected until the caller passes `selected`.
  expect(view.container.querySelector(".rw-details")).toBeNull()
})

test("a throwing redact propagates out of inspect and stores nothing", () => {
  const recorder = createInspectionRecorder({
    redact: () => {
      throw new Error("no")
    },
  })

  expect(() => recorder.inspect(record(1))).toThrow("no")
  expect(recorder.getLog().records).toEqual([])
})

test("clear notifies subscribers only when it changed something", () => {
  const recorder = createInspectionRecorder()
  const listener = vi.fn<() => void>()

  recorder.subscribe(listener)
  recorder.clear()
  expect(listener).not.toHaveBeenCalled()
  recorder.inspect(record(1))
  recorder.clear()
  expect(listener).toHaveBeenCalledTimes(2)
})

test("describeDecision names conflicts, forbidden handlers and passed guards", () => {
  const id = graph.edges[0]!.id

  expect(
    describeDecision(id, [
      record(1, { type: "guard", transitionId: id, result: true }),
    ]),
  ).toBe("GUARD PASSED · selection not observed")
  expect(
    describeDecision(id, [record(1, { type: "forbidden", transitionId: id })]),
  ).toBe("FORBIDDEN · event consumed")
  expect(
    describeDecision(id, [
      record(1, {
        type: "transition-conflict",
        transitionId: id,
        detail: { winner: "other" },
      }),
    ]),
  ).toBe('CONFLICTED · {"winner":"other"}')
  expect(
    describeDecision(id, [record(1, { type: "action", transitionId: id })]),
  ).toBe("OBSERVED")
})

test("the inspector lists decisions newest first, not entries or snapshots, up to `recent`", async () => {
  const recorder = createInspectionRecorder()
  const actor = createActor(accountMachine, {
    inspect: recorder.inspect,
  }).start()
  const view = render(
    provide(<ActorInspector actor={actor} graph={graph} recorder={recorder} />),
  )
  const rows = () =>
    [
      ...view.getByRole("list", { name: "Recent inspection records" }).children,
    ].map((row) => row.getAttribute("data-type"))

  await laidOut()
  expect(view.getByText(/^No decisions recorded yet\./)).toBeTruthy()
  await act(async () => actor.send({ type: "SUBMIT" }))
  expect(rows()).toEqual(["no-transition", "guard", "event"])
  expect(view.getByText("guard rejected")).toBeTruthy()
  await act(async () => {
    for (let index = 0; index < 8; index += 1) actor.send({ type: "SUBMIT" })
  })
  expect(rows()).toHaveLength(12)
  actor.stop()
})

test("event buttons turn off once the actor is no longer active", async () => {
  const actor = createActor(accountMachine).start()
  const view = render(
    provide(
      <ActorInspector
        actor={actor}
        graph={graph}
        events={[{ type: "SUBMIT" }]}
      />,
    ),
  )

  await laidOut()
  actor.send({ type: "EDIT", email: "ada@example.com" })
  await act(async () => actor.send({ type: "SUBMIT" }))
  expect(actor.getSnapshot().status).toBe("done")
  expect(
    (
      view.getByRole("group", { name: "Send event" })
        .firstElementChild as HTMLButtonElement
    ).disabled,
  ).toBe(true)
})

test("a controlled selection is reported to the host once per click and drawn from its value", async () => {
  const actor = createActor(accountMachine)
  const onSelect = vi.fn<(selection: GraphSelection | null) => void>()
  const submitted = graph.nodes.find((node) => node.key === "submitted")!
  const view = render(
    provide(
      <ActorInspector
        actor={actor}
        graph={graph}
        modeLabel="Custom label"
        selection={{ selected: null, onSelect }}
      />,
    ),
  )

  await laidOut()
  expect(view.getByText("Custom label")).toBeTruthy()
  fireEvent.click(
    view.getByRole("button", { name: /Select .* state submitted/ }),
  )
  expect(onSelect).toHaveBeenCalledExactlyOnceWith({
    type: "node",
    id: submitted.id,
  })
  // The host decided not to select it, so no details are drawn.
  expect(view.container.querySelector(".rw-details")).toBeNull()
})

test('records="all" also lists entries and snapshots, with raw ids', async () => {
  const recorder = createInspectionRecorder()
  const actor = createActor(accountMachine, {
    inspect: recorder.inspect,
  }).start()
  const view = render(
    provide(
      <ActorInspector
        actor={actor}
        graph={graph}
        recorder={recorder}
        records="all"
        recent={50}
      />,
    ),
  )
  const types = () =>
    [
      ...view.getByRole("list", { name: "Recent inspection records" }).children,
    ].map((row) => row.getAttribute("data-type"))

  await laidOut()
  await act(async () => actor.send({ type: "SUBMIT" }))
  expect(types()).toEqual(
    expect.arrayContaining(["entry", "snapshot", "guard"]),
  )
  const entry = recorder.getLog().records.find((item) => item.type === "entry")!

  expect(
    view.container.querySelector('[data-type="entry"]')?.textContent,
  ).toContain(entry.nodeId)
  actor.stop()
})
