import { createActor } from "@relayweave/statecharts"
import type { InspectionEvent } from "@relayweave/statecharts"
import { expect, test } from "vitest"
import {
  accountMachine,
  createRecorder,
  runWithInspection,
} from "./inspect-execution"

function collect(): {
  all: InspectionEvent[]
  actor: ReturnType<typeof create>
} {
  const all: InspectionEvent[] = []
  const actor = create((record) => all.push(record))

  return { all, actor }
}

function create(inspect: (record: InspectionEvent) => void) {
  return createActor(accountMachine, { inspect })
}

test("records are numbered 1, 2, 3… in the order things happened", () => {
  const { all, actor } = collect()

  actor.start()
  actor.send({ type: "SUBMIT" })
  expect(all.map((record) => record.sequence)).toEqual(
    all.map((_, index) => index + 1),
  )
  expect(new Set(all.map((record) => record.actorId)).size).toBe(1)
  expect(all.every((record) => record.version === 1)).toBe(true)
  expect(all[0]?.type).toBe("created")
  expect(all[1]?.type).toBe("started")
  actor.stop()
})

test("a rejected guard is evidence, and no transition follows", () => {
  const { all, actor } = collect()

  actor.start()
  const before = all.length

  actor.send({ type: "SUBMIT" })
  const types = all.slice(before).map((record) => record.type)

  expect(types).toEqual(["event", "guard", "no-transition"])
  const guard = all.find((record) => record.type === "guard")!

  expect(guard.result).toBe(false)
  expect(guard.event).toEqual({ type: "SUBMIT" })
  expect(guard.transitionId).toBeTypeOf("string")
  actor.stop()
})

test("a passing guard precedes the transition it selected, then the snapshot", () => {
  const { all, actor } = collect()

  actor.start()
  actor.send({ type: "EDIT", email: "ada@example.com" })
  const before = all.length

  actor.send({ type: "SUBMIT" })
  const records = all.slice(before)

  expect(records.map((record) => record.type)).toEqual([
    "event",
    "guard",
    "exit",
    "transition",
    "entry",
    "completed", // `submitted` is a final state
    "snapshot",
  ])
  expect(records[1]?.result).toBe(true)
  expect(records[1]?.transitionId).toBe(records[3]?.transitionId)
  expect(records.at(-1)?.snapshot?.value).toBe("submitted")
  actor.stop()
})

test("the recorder keeps only the newest records and drops event payloads", () => {
  const records = runWithInspection(5)

  expect(records).toHaveLength(5)
  const sequences = records.map((record) => record.sequence)

  expect(sequences).toEqual(sequences.toSorted((a, b) => a - b))
  expect(sequences[0]).toBeGreaterThan(1)
  expect(JSON.stringify(records)).not.toContain("ada@example.com")

  const everything = runWithInspection(1_000)

  expect(JSON.stringify(everything)).not.toContain("ada@example.com")
  expect(everything.some((record) => record.event?.type === "EDIT")).toBe(true)
})

test("a bound of zero retains nothing", () => {
  const recorder = createRecorder(0)
  const actor = createActor(accountMachine, { inspect: recorder.sink }).start()

  actor.stop()
  expect(recorder.records).toEqual([])
})

test("without an inspect option nothing is delivered", () => {
  const actor = createActor(accountMachine).start()

  actor.send({ type: "SUBMIT" })
  expect(actor.getSnapshot().value).toBe("editing")
  actor.stop()
})
