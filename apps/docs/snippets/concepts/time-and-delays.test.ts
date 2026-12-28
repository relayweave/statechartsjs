import {
  assign,
  createActor,
  createMachine,
  event,
  setup,
  restoreActor,
} from "@relayweave/statecharts"
import { expect, test } from "vitest"
import {
  ManualClock,
  panelMachine,
  retryMachine,
  runRetry,
} from "./time-and-delays"

import type { UnhandledActorError } from "@relayweave/statecharts"

/** Collects actor failures that nobody subscribed to, instead of printing them. */
function captureReports() {
  const reports: UnhandledActorError[] = []

  return {
    reports,
    reportError: (error: UnhandledActorError) => {
      reports.push(error)
    },
  }
}

test("numeric, named and dynamic delays fire at their resolved time", () => {
  expect(runRetry()).toEqual([
    "waiting",
    "trying",
    "waiting",
    "trying",
    "timedOut",
  ])
})

test("a dynamic delay sees the context at entry: 100, then 200 ms", () => {
  const clock = new ManualClock()
  const actor = createActor(retryMachine, { clock }).start()

  clock.advance(100)
  expect(actor.getSnapshot().context.attempt).toBe(1)
  actor.send({ type: "FAIL" })
  clock.advance(199)
  expect(actor.getSnapshot().matches("waiting")).toBe(true)
  clock.advance(1)
  expect(actor.getSnapshot().context.attempt).toBe(2)
})

test("leaving a state cancels its timers, so a stale timer never fires", () => {
  const clock = new ManualClock()
  const actor = createActor(retryMachine, { clock }).start()

  expect(clock.pending).toBe(1) // backoff
  clock.advance(100)
  expect(clock.pending).toBe(1) // attemptTimeout replaced backoff
  actor.send({ type: "SUCCEED" })
  expect(clock.pending).toBe(0)
  clock.advance(60_000)
  expect(actor.getSnapshot().value).toBe("done")
})

test("a dynamic delay is resolved once per entry, not on every context change", () => {
  let resolutions = 0
  const clock = new ManualClock()
  const machine = setup<{ context: { n: number } }>()({
    events: { BUMP: event() },
    delays: {
      wait: ({ context }) => {
        resolutions++

        return 100 + context.n
      },
    },
  }).createMachine({
    context: { n: 0 },
    initial: "waiting",
    states: {
      waiting: {
        after: { wait: "done" },
        on: {
          BUMP: { actions: assign(({ context }) => ({ n: context.n + 1 })) },
        },
      },
      done: { type: "final" },
    },
  })
  const actor = createActor(machine, { clock }).start()

  actor.send({ type: "BUMP" })
  actor.send({ type: "BUMP" })
  expect(resolutions).toBe(1)
  clock.advance(100)
  expect(actor.getSnapshot().status).toBe("done")
})

test("a retained parent keeps its timer while children change", () => {
  const clock = new ManualClock()
  const actor = createActor(panelMachine, { clock }).start()

  clock.advance(20_000)
  actor.send({ type: "SELECT" })
  actor.send({ type: "BACK" })
  actor.send({ type: "SELECT" })
  expect(actor.getSnapshot().matches({ open: "detail" })).toBe(true)
  expect(clock.pending).toBe(1)
  clock.advance(9_999)
  expect(actor.getSnapshot().matches("open")).toBe(true)
  clock.advance(1)
  expect(actor.getSnapshot().value).toBe("closed")
  expect(actor.getSnapshot().context.closedBy).toBe("timeout")
  expect(clock.pending).toBe(0)
})

test("explicit reentry restarts the timer and the initial child", () => {
  const clock = new ManualClock()
  const actor = createActor(panelMachine, { clock }).start()

  clock.advance(20_000)
  actor.send({ type: "SELECT" })
  actor.send({ type: "REOPEN" })
  expect(actor.getSnapshot().matches({ open: "list" })).toBe(true)
  clock.advance(20_000)
  expect(actor.getSnapshot().matches("open")).toBe(true)
  clock.advance(10_000)
  expect(actor.getSnapshot().value).toBe("closed")
})

test("exiting early cancels the timer", () => {
  const clock = new ManualClock()
  const actor = createActor(panelMachine, { clock }).start()

  actor.send({ type: "CLOSE" })
  expect(clock.pending).toBe(0)
  clock.advance(60_000)
  expect(actor.getSnapshot().context.closedBy).toBe("user")
})

test("a negative delay fails the actor instead of firing immediately", () => {
  const { reports, reportError } = captureReports()

  const machine = setup<{ context: { ms: number } }>()({
    events: { GO: event() },
    delays: { wait: ({ context }) => context.ms },
  }).createMachine({
    context: { ms: -1 },
    initial: "waiting",
    states: { waiting: { after: { wait: "done" } }, done: {} },
  })
  const actor = createActor(machine, {
    reportError,
    clock: new ManualClock(),
  }).start()

  expect(actor.getSnapshot().status).toBe("error")
  expect(String(actor.getSnapshot().error)).toMatch(/non-negative delay/)
  expect(reports).toHaveLength(1)
})

test("checkpointing pending timers needs a clock that reports now()", () => {
  const machine = createMachine({ version: "1", after: { 100: {} } })
  const clock = new ManualClock()
  const actor = createActor(machine, { clock }).start()

  clock.advance(30)
  expect(
    actor.getPersistedSnapshot().timers.map((timer) => timer.remaining),
  ).toEqual([70])
  actor.stop()

  const withoutNow = createActor(machine, {
    clock: { setTimeout: () => 1, clearTimeout: () => {} },
  }).start()

  expect(() => withoutNow.getPersistedSnapshot()).toThrow(/clock\.now/)
  withoutNow.stop()
})

test("a timer with no target fires once per entry and is not rearmed", () => {
  const clock = new ManualClock()
  const machine = setup<{ context: { fired: number } }>()({
    events: { NOOP: event() },
  }).createMachine({
    context: { fired: 0 },
    after: {
      10: { actions: assign(({ context }) => ({ fired: context.fired + 1 })) },
    },
  })
  const actor = createActor(machine, { clock }).start()

  clock.advance(1_000)
  expect(actor.getSnapshot().context.fired).toBe(1)
  expect(clock.pending).toBe(0)
})

test("a named delay with no implementation is rejected when the actor is created", () => {
  const machine = createMachine({
    initial: "waiting",
    states: { waiting: { after: { missing: "done" } }, done: {} },
  })

  expect(() => createActor(machine, { clock: new ManualClock() })).toThrow(
    /delay "missing" \(machine\.states\.waiting\.after\.missing\)/,
  )
})

test("a child machine's timers run on the parent's clock", () => {
  const clock = new ManualClock()
  const child = createMachine({ after: { 100: {} } })
  const parent = createMachine({ invoke: { src: child } })
  const actor = createActor(parent, { clock }).start()

  expect(clock.pending).toBe(1)
  actor.stop()
  expect(clock.pending).toBe(0)
})

test("the manual clock runs due timers by deadline, then by creation order", () => {
  const clock = new ManualClock()
  const ran: string[] = []

  clock.setTimeout(() => ran.push("late"), 20)
  clock.setTimeout(() => ran.push("first"), 10)
  clock.setTimeout(() => ran.push("second"), 10)
  clock.advance(20)

  expect(ran).toEqual(["first", "second", "late"])
  expect(clock.pending).toBe(0)
})

test("a restored timer keeps its saved remaining time and does not re-evaluate a dynamic delay", () => {
  let evaluations = 0
  const clock = new ManualClock()
  const machine = setup<{ context: Record<string, never> }>()({
    events: { NOOP: event() },
    delays: {
      wait: () => {
        evaluations++

        return 100
      },
    },
  }).createMachine({
    version: "1",
    context: {},
    initial: "waiting",
    states: { waiting: { after: { wait: "done" } }, done: { type: "final" } },
  })
  const first = createActor(machine, { clock }).start()

  clock.advance(30)
  const snapshot = JSON.parse(
    JSON.stringify(first.getPersistedSnapshot()),
  ) as unknown

  first.stop()
  const restored = restoreActor(machine, {
    snapshot,
    clock,
    restore: { context: () => ({}) },
  }).start()

  clock.advance(69)
  expect(restored.getSnapshot().matches("waiting")).toBe(true)
  clock.advance(1)
  expect(restored.getSnapshot().status).toBe("done")
  expect(evaluations).toBe(1)
})
