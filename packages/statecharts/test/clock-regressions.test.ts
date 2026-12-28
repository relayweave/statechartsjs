import { afterEach, expect, it, vi } from "vitest"
import {
  assign,
  createActor,
  createMachine,
  restoreActor,
} from "../src/index.js"

const nativeMaximum = 2_147_483_647
const delay = nativeMaximum + 25

function model() {
  return createMachine<{ count: number }>({
    id: "long-clock",
    version: "1",
    context: { count: 7 },
    initial: "waiting",
    states: {
      waiting: {
        after: {
          [delay]: {
            target: "fired",
            actions: assign(({ context }) => ({ count: context.count + 1 })),
          },
        },
        on: { CANCEL: "idle" },
      },
      idle: { on: { START: "waiting" } },
      fired: { type: "final" },
    },
  })
}

afterEach(() => {
  vi.useRealTimers()
})

it("waits the full oversized native delay and restores only the paused remainder", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
  const machine = model()
  const first = createActor(machine).start()

  vi.advanceTimersByTime(nativeMaximum - 1)
  expect(first.getSnapshot().matches("waiting")).toBe(true)
  vi.advanceTimersByTime(1)
  expect(first.getSnapshot().matches("waiting")).toBe(true)
  const checkpoint = first.getPersistedSnapshot()

  expect(checkpoint.timers.map((timer) => timer.remaining)).toEqual([25])
  first.stop()
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(1000)
  const restored = restoreActor(machine, {
    snapshot: checkpoint,
    restore: {
      context(value) {
        if (
          typeof value !== "object" ||
          value === null ||
          !("count" in value) ||
          typeof value.count !== "number"
        ) {
          throw new TypeError("count required")
        }

        return { count: value.count }
      },
    },
  }).start()

  vi.advanceTimersByTime(24)
  expect(restored.getSnapshot().matches("waiting")).toBe(true)
  vi.advanceTimersByTime(1)
  expect(restored.getSnapshot()).toMatchObject({
    value: "fired",
    status: "done",
    context: { count: 8 },
  })
  expect(vi.getTimerCount()).toBe(0)
})

it("cancels a long countdown between chunks and starts a fresh deadline on reentry", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
  const actor = createActor(model()).start()

  vi.advanceTimersByTime(nativeMaximum)
  actor.send({ type: "CANCEL" })
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(100)
  expect(actor.getSnapshot().matches("idle")).toBe(true)
  actor.send({ type: "START" })
  vi.advanceTimersByTime(25)
  expect(actor.getSnapshot().matches("waiting")).toBe(true)
  vi.advanceTimersByTime(nativeMaximum)
  expect(actor.getSnapshot()).toMatchObject({
    value: "fired",
    status: "done",
    context: { count: 8 },
  })
  expect(vi.getTimerCount()).toBe(0)
})
