import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  assign,
  createActor,
  createMachine,
  emit,
  fromCallback,
  setup,
} from "../src/index.js"

import type { UnhandledActorError } from "../src/index.js"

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

const reported: (() => void)[] = []

beforeEach(() => {
  reported.length = 0
  vi.stubGlobal("queueMicrotask", (callback: () => void) => {
    reported.push(callback)
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

it("keeps subscribers and the mailbox usable when another subscriber throws", () => {
  const failure = new Error("consumer failure")
  const model = createMachine<{ count: number }>({
    context: { count: 0 },
    on: {
      ADD: { actions: assign(({ context }) => ({ count: context.count + 1 })) },
    },
  })
  const actor = createActor(model)
  const bad = actor.subscribe(() => {
    throw failure
  })
  const seen: number[] = []

  actor.subscribe((snapshot) => seen.push(snapshot.context.count))
  actor.start()
  actor.send({ type: "ADD" })
  expect(seen).toEqual([0, 1])
  expect(actor.getSnapshot().status).toBe("active")
  expect(reported).toHaveLength(2)

  for (const notify of reported) expect(notify).toThrow(failure)
  bad.unsubscribe()
  actor.stop()
})

it("isolates inspector and emitted-listener failures without changing guard selection or peer delivery", () => {
  const inspectFailure = new Error("inspection failure")
  const listenerFailure = new Error("listener failure")
  let guards = 0
  const model = setup({
    types: {} as {
      context: Record<string, never>
      events: { type: "GO" }
      emitted: { type: "notice"; value: number }
    },
  }).createMachine({
    initial: "one",
    states: {
      one: {
        on: {
          GO: {
            target: "two",
            guard: () => {
              guards++

              return true
            },
            actions: emit({ type: "notice", value: 7 }),
          },
        },
      },
      two: {},
    },
  })
  const actor = createActor(model, {
    inspect: (event) => {
      if (event.type === "guard") throw inspectFailure
    },
  })

  actor.on("notice", () => {
    throw listenerFailure
  })
  const values: number[] = []

  actor.on("notice", (event) => values.push(event.value))
  actor.start().send({ type: "GO" })
  expect(actor.getSnapshot().value).toBe("two")
  expect(guards).toBe(1)
  expect(values).toEqual([7])
  expect(reported).toHaveLength(2)
  expect(reported[0]).toThrow(inspectFailure)
  expect(reported[1]).toThrow(listenerFailure)
  actor.stop()
})

it("notifies every terminal observer and cleans resources despite completion/error consumer failures", () => {
  let disposed = 0
  const model = createMachine({
    initial: "live",
    states: {
      live: {
        invoke: {
          src: fromCallback(() => () => {
            disposed++
          }),
        },
        on: { FINISH: "done" },
      },
      done: { type: "final" },
    },
  })
  const actor = createActor(model)
  const failure = new Error("completion listener")
  let completed = 0

  actor.subscribe({
    complete: () => {
      throw failure
    },
  })
  actor.subscribe({
    complete: () => {
      completed++
    },
  })
  actor.start().send({ type: "FINISH" })
  expect(disposed).toBe(1)
  expect(completed).toBe(1)
  expect(actor.getSnapshot().status).toBe("done")
  expect(reported[0]).toThrow(failure)

  const failed = createActor(
    createMachine({
      entry: () => {
        throw new Error("action failed")
      },
    }),
  )
  const observed: unknown[] = []

  failed.subscribe({
    error: () => {
      throw new Error("error listener")
    },
  })
  failed.subscribe({ error: (error) => observed.push(error) })
  failed.start()
  expect(observed[0]).toMatchObject({ message: "action failed" })
  expect(failed.getSnapshot().status).toBe("error")
  expect(reported[1]).toThrow("error listener")
})

it("diagnoses promise-returning actions instead of silently detaching asynchronous work", () => {
  const { reports, reportError } = captureReports()

  const actor = createActor(
    createMachine({
      initial: "live",
      states: {
        live: { on: { SAVE: { actions: async () => "unowned result" } } },
      },
    }),
    { reportError },
  ).start()

  actor.send({ type: "SAVE" })
  expect(actor.getSnapshot().status).toBe("error")
  expect(actor.getSnapshot().error).toBeInstanceOf(TypeError)
  expect(actor.getSnapshot().error).toMatchObject({
    message: expect.stringContaining("invoked fromPromise/fromCallback"),
  })
  expect(reports).toHaveLength(1)
})
