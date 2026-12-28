import { createActor, createMachine } from "@relayweave/statecharts"
import type { InspectionEvent } from "@relayweave/statecharts"
import { expect, it } from "vitest"
import { createInspectionRecorder } from "../src/ui/live/recorder.js"

const machine = createMachine({
  id: "counter",
  initial: "idle",
  context: { secret: "s3cret-context" },
  states: {
    idle: { on: { NEXT: "busy" } },
    busy: { on: { NEXT: "idle" } },
  },
})

function run(inspect: (record: InspectionEvent) => void, steps: number) {
  const actor = createActor(machine, { inspect }).start()

  for (let step = 0; step < steps; step += 1) actor.send({ type: "NEXT" })

  return actor
}

it("keeps only the newest records and counts what the bound pushed out", () => {
  const recorder = createInspectionRecorder({ limit: 5 })
  const all: InspectionEvent[] = []

  run((record) => {
    all.push(record)
    recorder.inspect(record)
  }, 4)

  const { records, dropped } = recorder.getLog()

  expect(all.length).toBeGreaterThan(5)
  expect(records.map((record) => record.sequence)).toEqual(
    all.slice(-5).map((record) => record.sequence),
  )
  expect(dropped).toBe(all.length - 5)
})

it("publishes a new log object per change and notifies subscribers until they leave", () => {
  const recorder = createInspectionRecorder()
  const seen: number[] = []
  const stop = recorder.subscribe(() =>
    seen.push(recorder.getLog().records.length),
  )
  const before = recorder.getLog()

  run(recorder.inspect, 1)
  stop()
  const after = recorder.getLog()

  run(recorder.inspect, 1)
  expect(after).not.toBe(before)
  expect(before.records).toEqual([])
  expect(seen.at(0)).toBe(1)
  expect(seen.at(-1)).toBe(after.records.length)
  expect(recorder.getLog().records.length).toBeGreaterThan(after.records.length)
})

it("redacts before storing and drops records that return null", () => {
  const recorder = createInspectionRecorder({
    redact: (record) =>
      record.type === "snapshot" || record.type === "entry"
        ? null
        : record.event
          ? { ...record, event: { type: record.event.type } }
          : record,
  })
  const actor = createActor(machine, { inspect: recorder.inspect }).start()

  actor.send({ type: "NEXT", payload: "personal" } as never)
  const { records } = recorder.getLog()

  expect(records.some((record) => record.type === "snapshot")).toBe(false)
  expect(records.some((record) => record.type === "entry")).toBe(false)
  expect(records.find((record) => record.type === "transition")?.event).toEqual(
    {
      type: "NEXT",
    },
  )
  expect(JSON.stringify(records)).not.toContain("personal")
})

it("never retains the context the runtime attaches to a snapshot record", () => {
  const recorder = createInspectionRecorder()

  run(recorder.inspect, 1)
  const snapshots = recorder
    .getLog()
    .records.filter((record) => record.snapshot)

  expect(snapshots.length).toBeGreaterThan(0)
  expect(Object.keys(snapshots[0]!.snapshot!).toSorted()).toEqual([
    "active",
    "status",
    "value",
  ])
  expect(JSON.stringify(recorder.getLog())).not.toContain("s3cret-context")
})

it("clear empties the log and resets the dropped count", () => {
  const recorder = createInspectionRecorder({ limit: 2 })

  run(recorder.inspect, 2)
  expect(recorder.getLog().dropped).toBeGreaterThan(0)
  recorder.clear()
  expect(recorder.getLog()).toEqual({ records: [], dropped: 0 })
})

it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
  "rejects the limit %s",
  (limit) => {
    expect(() => createInspectionRecorder({ limit })).toThrow(RangeError)
  },
)
