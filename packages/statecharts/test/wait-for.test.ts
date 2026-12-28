import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  assign,
  createActor,
  createMachine,
  event,
  payload,
  setup,
  waitFor,
  WaitForTimeoutError,
} from "../src/index.js"
import type { Clock } from "../src/index.js"

const failure = new Error("save failed")
const machine = setup<{ context: { count: number }; output: number }>()({
  events: {
    ADD: payload<{ amount: number }>(),
    FINISH: event(),
    FAIL: event(),
  },
}).createMachine({
  context: { count: 0 },
  output: ({ context }) => context.count,
  initial: "active",
  states: {
    active: {
      on: {
        ADD: {
          actions: assign(({ context, event: message }) => ({
            count: context.count + message.amount,
          })),
        },
        FINISH: "done",
        FAIL: {
          actions: () => {
            throw failure
          },
        },
      },
    },
    done: { type: "final" },
  },
})

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it("returns the current snapshot without starting a borrowed actor", async () => {
  const actor = createActor(machine)

  await expect(
    waitFor(actor, (snapshot) => snapshot.context.count === 0, { timeout: 10 }),
  ).resolves.toBe(actor.getSnapshot())
  actor.send({ type: "ADD", amount: 1 })
  expect(actor.getSnapshot().context.count).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
  actor.start().send({ type: "ADD", amount: 1 })
  expect(actor.getSnapshot().context.count).toBe(2)
  actor.stop()
})

it("skips synchronous current-snapshot replay and unsubscribes after success", async () => {
  const actor = createActor(machine).start()
  const seen: number[] = []
  const controller = new AbortController()
  const pending = waitFor(
    actor,
    (snapshot) => {
      seen.push(snapshot.context.count)

      return snapshot.context.count === 2
    },
    { timeout: 100, signal: controller.signal },
  )

  actor.send({ type: "ADD", amount: 2 })
  await expect(pending).resolves.toBe(actor.getSnapshot())
  actor.send({ type: "ADD", amount: 3 })
  expect(seen).toEqual([0, 2])
  expect(actor.getSnapshot().context.count).toBe(5)
  expect(vi.getTimerCount()).toBe(0)
  actor.stop()
})

it("cleans a subscription when synchronous replay settles before its disposer returns", async () => {
  const actor = createActor(machine).start()
  const seen: number[] = []
  const pending = waitFor(
    actor,
    (snapshot) => {
      seen.push(snapshot.context.count)

      if (snapshot.context.count === 0) actor.send({ type: "ADD", amount: 1 })

      return snapshot.context.count === 1
    },
    { timeout: 100 },
  )

  await expect(pending).resolves.toMatchObject({ context: { count: 1 } })
  actor.send({ type: "ADD", amount: 1 })
  expect(seen).toEqual([0, 1])
  expect(vi.getTimerCount()).toBe(0)
  actor.stop()
})

it("resolves matching completion output before the completion notification", async () => {
  const actor = createActor(machine).start()
  const pending = waitFor(actor, (snapshot) => snapshot.status === "done", {
    timeout: 10,
  })

  actor.send({ type: "ADD", amount: 4 })
  actor.send({ type: "FINISH" })
  await expect(pending).resolves.toMatchObject({ status: "done", output: 4 })
  expect(vi.getTimerCount()).toBe(0)
})

it.each(["done", "stopped"] as const)(
  "rejects unmatched %s actors and clears pending resources",
  async (terminal) => {
    const actor = createActor(machine).start()
    const controller = new AbortController()
    const pending = waitFor(actor, () => false, {
      timeout: 100,
      signal: controller.signal,
    })

    if (terminal === "done") actor.send({ type: "FINISH" })
    else actor.stop()
    await expect(pending).rejects.toThrow(
      "Actor terminated without satisfying predicate",
    )
    expect(actor.getSnapshot().status).toBe(terminal)
    expect(vi.getTimerCount()).toBe(0)
  },
)

it("rejects an already-final actor even before start instead of hanging", async () => {
  const actor = createActor(createMachine({ type: "final" }))

  await expect(waitFor(actor, () => false)).rejects.toThrow(
    "Actor terminated without satisfying predicate",
  )
  expect(actor.getSnapshot().status).toBe("done")
})

it("preserves actor failures for pending and already-failed waits", async () => {
  const actor = createActor(machine).start()
  const pending = waitFor(actor, () => false, { timeout: 100 })

  actor.send({ type: "FAIL" })
  await expect(pending).rejects.toBe(failure)
  await expect(waitFor(actor, () => false)).rejects.toBe(failure)
  expect(actor.getSnapshot().error).toBe(failure)
  expect(vi.getTimerCount()).toBe(0)
})

it.each(["current", "future"] as const)(
  "rejects %s predicate failures without failing or retaining the actor",
  async (phase) => {
    const actor = createActor(machine).start()
    const controller = new AbortController()
    const seen: number[] = []
    const pending = waitFor(
      actor,
      (snapshot) => {
        seen.push(snapshot.context.count)

        if (phase === "current" || snapshot.context.count === 1) throw failure

        return false
      },
      { timeout: 100, signal: controller.signal },
    )

    if (phase === "future") actor.send({ type: "ADD", amount: 1 })
    await expect(pending).rejects.toBe(failure)
    actor.send({ type: "ADD", amount: 2 })
    expect(actor.getSnapshot().status).toBe("active")
    expect(seen).toEqual(phase === "current" ? [0] : [0, 1])
    expect(vi.getTimerCount()).toBe(0)
    actor.stop()
  },
)

it("honors a pre-aborted signal before evaluating a matching predicate", async () => {
  const actor = createActor(machine).start()
  const controller = new AbortController()

  controller.abort(failure)
  let evaluations = 0

  await expect(
    waitFor(
      actor,
      () => {
        evaluations++

        return true
      },
      {
        signal: controller.signal,
        timeout: 10,
      },
    ),
  ).rejects.toBe(failure)
  expect(evaluations).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
  expect(actor.getSnapshot().status).toBe("active")
  actor.stop()
})

it("aborts only its wait and removes its observer and timeout", async () => {
  const actor = createActor(machine).start()
  const controller = new AbortController()
  const seen: number[] = []
  const pending = waitFor(
    actor,
    (snapshot) => {
      seen.push(snapshot.context.count)

      return false
    },
    {
      signal: controller.signal,
      timeout: 100,
    },
  )

  controller.abort("cancelled by owner")
  await expect(pending).rejects.toBe("cancelled by owner")
  actor.send({ type: "ADD", amount: 2 })
  expect(actor.getSnapshot().context.count).toBe(2)
  expect(seen).toEqual([0])
  expect(vi.getTimerCount()).toBe(0)
  actor.stop()
})

it("settles an abort raised during predicate evaluation without subscribing afterward", async () => {
  const actor = createActor(machine).start()
  const controller = new AbortController()
  let evaluations = 0
  const pending = waitFor(
    actor,
    () => {
      evaluations++
      controller.abort(failure)

      return true
    },
    { signal: controller.signal, timeout: 100 },
  )

  await expect(pending).rejects.toBe(failure)
  actor.send({ type: "ADD", amount: 1 })
  expect(evaluations).toBe(1)
  expect(vi.getTimerCount()).toBe(0)
  actor.stop()
})

it("times out without stopping the actor or observing later snapshots", async () => {
  const actor = createActor(machine).start()
  const controller = new AbortController()
  const seen: number[] = []
  const pending = waitFor(
    actor,
    (snapshot) => {
      seen.push(snapshot.context.count)

      return false
    },
    {
      timeout: 10,
      signal: controller.signal,
    },
  )
  const rejected = pending.catch((error: unknown) => error)

  await vi.advanceTimersByTimeAsync(9)
  expect(vi.getTimerCount()).toBe(1)
  await vi.advanceTimersByTimeAsync(1)
  const timeoutError = await rejected

  expect(timeoutError).toBeInstanceOf(WaitForTimeoutError)
  expect(timeoutError).toMatchObject({
    name: "WaitForTimeoutError",
    timeout: 10,
    message: "Timeout of 10 ms exceeded",
  })
  actor.send({ type: "ADD", amount: 1 })
  expect(actor.getSnapshot().context.count).toBe(1)
  expect(seen).toEqual([0])
  expect(vi.getTimerCount()).toBe(0)
  actor.stop()
})

it("cleans a zero-valued timeout handle returned after a synchronous injected expiry", async () => {
  const actor = createActor(machine).start()
  const cleared: unknown[] = []
  const clock: Clock = {
    setTimeout(callback) {
      callback()

      return 0
    },
    clearTimeout(handle) {
      cleared.push(handle)
    },
  }

  await expect(
    waitFor(actor, () => false, { timeout: 0, clock }),
  ).rejects.toThrow("Timeout of 0 ms exceeded")
  expect(cleared).toEqual([0])
  expect(vi.getTimerCount()).toBe(0)
  expect(actor.getSnapshot().status).toBe("active")
  actor.stop()
})

it.each([-1, NaN, -Infinity])(
  "rejects invalid timeout %s without evaluating predicates or allocating timers",
  async (timeout) => {
    const actor = createActor(machine)
    let evaluations = 0

    await expect(
      waitFor(
        actor,
        () => {
          evaluations++

          return false
        },
        { timeout },
      ),
    ).rejects.toThrow("waitFor.timeout")
    expect(evaluations).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    actor.stop()
  },
)

it("resolves final-state waits and rejects unmatched termination", async () => {
  const local = createActor(
    createMachine({
      initial: "active",
      output: 7,
      states: { active: { on: { FINISH: "done" } }, done: { type: "final" } },
    }),
  )
  const pending = waitFor(local, (snapshot) => snapshot.status === "done")

  local.start()
  local.send({ type: "FINISH" })
  await expect(pending).resolves.toMatchObject({
    value: "done",
    status: "done",
    output: 7,
  })
  await expect(waitFor(local, () => false)).rejects.toThrow(
    "Actor terminated without satisfying predicate",
  )

  expect(vi.getTimerCount()).toBe(0)
})
