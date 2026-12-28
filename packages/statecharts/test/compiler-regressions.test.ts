import { expect, it } from "vitest"
import {
  createActor,
  createMachine,
  parseGraph,
  type Clock,
  type InspectionEvent,
  restoreActor,
} from "../src/index.js"

function decodeEmpty(value: unknown): Record<string, never> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).length !== 0
  )
    throw new TypeError("empty context required")

  return {}
}

class ManualClock implements Clock {
  time = 0
  next = 0
  readonly jobs = new Map<number, { at: number; run: () => void }>()

  now(): number {
    return this.time
  }

  setTimeout(run: () => void, delay: number): unknown {
    const id = ++this.next

    this.jobs.set(id, { at: this.time + delay, run })

    return id
  }

  clearTimeout(id: unknown): void {
    if (typeof id === "number") this.jobs.delete(id)
  }

  advance(ms: number): void {
    const end = this.time + ms

    for (;;) {
      const dueTimers = [...this.jobs.entries()].filter(
        ([, job]) => job.at <= end,
      )

      dueTimers.sort((a, b) => a[1].at - b[1].at || a[0] - b[0])
      const due = dueTimers[0]

      if (!due) break
      this.time = due[1].at
      this.jobs.delete(due[0])
      due[1].run()
    }

    this.time = end
  }
}

it("keeps delimiter-colliding parallel timers independent through cancellation and resume", () => {
  const clock = new ManualClock()
  const machine = createMachine(
    {
      id: "timer-collisions",
      version: "1",
      type: "parallel",
      states: {
        left: {
          initial: "waiting",
          states: {
            waiting: { id: "clock:after", after: { foo: "done" } },
            done: { type: "final" },
          },
        },
        right: {
          initial: "waiting",
          states: {
            waiting: {
              id: "clock",
              after: { "after:foo": "done" },
              on: { CANCEL: "cancelled" },
            },
            done: { type: "final" },
            cancelled: {},
          },
        },
      },
    },
    {
      delays: { foo: 10, "after:foo": 20 },
    },
  )
  const original = createActor(machine, { clock }).start()
  const checkpoint = original.getPersistedSnapshot()

  original.stop()

  const resumedClock = new ManualClock()
  const resumed = restoreActor(machine, {
    clock: resumedClock,
    snapshot: checkpoint,
    restore: { context: decodeEmpty },
  }).start()

  resumed.send({ type: "CANCEL" })
  expect(resumedClock.jobs.size).toBe(1)
  resumedClock.advance(10)
  expect(resumed.getSnapshot().matches("left.done")).toBe(true)
  expect(resumed.getSnapshot().matches("right.cancelled")).toBe(true)
  expect(resumedClock.jobs.size).toBe(0)
  resumed.stop()
})

it("keeps event-delimiter-colliding timer events owned by their parallel region", () => {
  const clock = new ManualClock()
  const actor = createActor(
    createMachine(
      {
        type: "parallel",
        states: {
          first: {
            initial: "waiting",
            states: {
              waiting: {
                id: "one.two",
                after: { wait: "done" },
              },
              done: { type: "final" },
            },
          },
          second: {
            initial: "waiting",
            states: {
              waiting: {
                id: "two",
                after: { "wait.one": "done" },
              },
              done: { type: "final" },
            },
          },
        },
      },
      { delays: { wait: 5, "wait.one": 10 } },
    ),
    { clock },
  ).start()

  clock.advance(5)
  expect(actor.getSnapshot().matches("first.done")).toBe(true)
  expect(actor.getSnapshot().matches("second.waiting")).toBe(true)
  expect(clock.jobs.size).toBe(1)
  clock.advance(5)
  expect(actor.getSnapshot().status).toBe("done")
  actor.stop()
})

it("round-trips unique transition identities for reserved names and delimiter pairs", () => {
  const graph = createMachine({
    id: "node:a",
    initial: "a",
    states: {
      a: { on: { always: "b" }, always: "c" },
      b: {},
      c: {},
      "a:c": {},
    },
  }).getGraph()
  const parsed = parseGraph(graph)
  const ids = parsed.edges.map((edge) => edge.id)

  expect(new Set(ids).size).toBe(ids.length)
  expect(parsed.edges.some((edge) => edge.kind === "always")).toBe(true)
  expect(
    parsed.edges.some(
      (edge) => edge.kind === "event" && edge.event === "always",
    ),
  ).toBe(true)
  const delimiterPairs = createMachine({
    initial: "first",
    states: {
      first: { id: "node:a", on: { c: "target" } },
      second: { id: "node", on: { "a:c": "target" } },
      target: {},
    },
  }).getGraph()
  const pairEdges = parseGraph(delimiterPairs).edges

  expect(new Set(pairEdges.map((edge) => edge.id)).size).toBe(pairEdges.length)
})
it("preserves unique graph IDs in transition inspection evidence", () => {
  const machine = createMachine({
    initial: "a",
    states: {
      a: { on: { always: "b" }, always: { guard: () => false } },
      b: {},
    },
  })
  const graph = parseGraph(machine.getGraph())
  const traces: InspectionEvent[] = []
  const actor = createActor(machine, {
    inspect: (event) => traces.push(event),
  }).start()

  actor.send({ type: "always" })
  const selected = traces.find((event) => event.type === "transition")
  const graphEventEdge = graph.edges.find(
    (edge) => edge.kind === "event" && edge.event === "always",
  )

  expect(selected?.transitionId).toBe(graphEventEdge?.id)
  expect(new Set(graph.edges.map((edge) => edge.id)).size).toBe(
    graph.edges.length,
  )
  actor.stop()
})

it("does not expose mutable engine-owned history, including after restore snapshots", () => {
  const machine = createMachine({
    id: "history-immutability",
    version: "1",
    initial: "work",
    states: {
      work: {
        initial: "a",
        states: {
          memory: { type: "history", history: "deep" },
          a: { on: { NEXT: "b" } },
          b: {},
        },
        on: { LEAVE: "closed" },
      },
      closed: { on: { RETURN: "work.memory" } },
    },
  })
  const actor = createActor(machine).start()

  actor.send({ type: "NEXT" })
  actor.send({ type: "LEAVE" })
  const exposed = actor.getSnapshot().history!
  const record = Object.values(exposed)[0]!

  expect(Object.isFrozen(exposed)).toBe(true)
  expect(Object.isFrozen(record)).toBe(true)
  expect(Reflect.set(record, 0, "history-immutability.work.a")).toBe(false)
  actor.send({ type: "RETURN" })
  expect(actor.getSnapshot().matches("work.b")).toBe(true)

  actor.send({ type: "LEAVE" })
  const checkpoint = actor.getPersistedSnapshot()
  const restored = restoreActor(machine, {
    snapshot: checkpoint,
    restore: { context: decodeEmpty },
  }).start()
  const restoredHistory = restored.getSnapshot().history!
  const restoredRecord = Object.values(restoredHistory)[0]!

  expect(Object.isFrozen(restoredHistory)).toBe(true)
  expect(Object.isFrozen(restoredRecord)).toBe(true)
  expect(Reflect.set(restoredRecord, 0, "history-immutability.work.a")).toBe(
    false,
  )
  restored.send({ type: "RETURN" })
  expect(restored.getSnapshot().matches("work.b")).toBe(true)
  actor.stop()
  restored.stop()
})

it("treats an explicitly undefined machine version as absent for persistence", () => {
  const actor = createActor(
    createMachine({
      id: "missing-version",
      version: undefined,
      context: { count: 0 },
    }),
  ).start()

  expect(() => actor.getPersistedSnapshot()).toThrow(/explicit machine version/)
  actor.stop()
})
