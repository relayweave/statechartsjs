import { expect, it } from "vitest"
import { assign, createActor, persistCheckpoints, setup } from "../src/index.js"
import type { PersistedSnapshot } from "../src/index.js"

const machine = setup({
  types: {} as {
    context: { count: number }
    events: { type: "INC" } | { type: "FINISH" }
  },
}).createMachine({
  id: "counter",
  version: "1",
  context: { count: 0 },
  initial: "running",
  states: {
    running: {
      on: {
        INC: {
          actions: assign(({ context }) => ({ count: context.count + 1 })),
        },
        FINISH: "done",
      },
    },
    done: { type: "final" },
  },
})
const counts = (saved: readonly PersistedSnapshot[]): unknown[] =>
  saved.map(
    (checkpoint) => (checkpoint.state.context as { count: number }).count,
  )

function store() {
  const saved: PersistedSnapshot[] = []
  const errors: unknown[] = []
  let cleared = 0

  return {
    saved,
    errors,
    get cleared() {
      return cleared
    },
    options: {
      save: (checkpoint: PersistedSnapshot) => {
        saved.push(checkpoint)
      },
      clear: () => {
        cleared++
      },
      onError: (error: unknown) => {
        errors.push(error)
      },
    },
  }
}

it("saves the initial and each later state, and stops after unsubscribe", () => {
  const target = store()
  const actor = createActor(machine)
  const subscription = persistCheckpoints(actor, target.options)

  expect(target.saved).toEqual([])
  actor.start()
  actor.send({ type: "INC" })
  expect(counts(target.saved)).toEqual([0, 1])
  subscription.unsubscribe()
  actor.send({ type: "INC" })
  expect(counts(target.saved)).toEqual([0, 1])
  actor.stop()
})

it("writes after every subscriber has run even when an earlier subscriber sends", () => {
  const target = store()
  const actor = createActor(machine)

  actor.subscribe((snapshot) => {
    if (snapshot.context.count === 1) actor.send({ type: "INC" })
  })
  persistCheckpoints(actor, target.options)
  actor.start()
  actor.send({ type: "INC" })

  expect(target.errors).toEqual([])
  expect(counts(target.saved)).toEqual([0, 2])
  actor.stop()
})

it("coalesces publications of one macrostep chain into a write of the latest state", () => {
  const target = store()
  const actor = createActor(machine)

  persistCheckpoints(actor, target.options)
  actor.subscribe((snapshot) => {
    if (snapshot.context.count === 1) {
      actor.send({ type: "INC" })
      actor.send({ type: "INC" })
    }
  })
  actor.start()
  actor.send({ type: "INC" })

  expect(counts(target.saved)).toEqual([0, 3])
  actor.stop()
})

it("keeps the last checkpoint on stop and clears on done", () => {
  const stopped = store()
  const first = createActor(machine)

  persistCheckpoints(first, stopped.options)
  first.start().send({ type: "INC" })
  first.stop()
  expect(counts(stopped.saved)).toEqual([0, 1])
  expect(stopped.cleared).toBe(0)

  const finished = store()
  const second = createActor(machine)

  persistCheckpoints(second, finished.options)
  second.start().send({ type: "INC" })
  second.send({ type: "FINISH" })
  expect(counts(finished.saved)).toEqual([0, 1])
  expect(finished.cleared).toBe(1)
})

it("saves state that was sent immediately before stop", () => {
  const target = store()
  const actor = createActor(machine)

  persistCheckpoints(actor, target.options)
  actor.start()
  actor.send({ type: "INC" })
  actor.stop()
  expect(counts(target.saved)).toEqual([0, 1])
})

it("clears when the actor fails", () => {
  const target = store()
  const failing = createActor(
    setup({ types: {} as { events: { type: "BOOM" } } }).createMachine({
      id: "failing",
      version: "1",
      on: {
        BOOM: {
          actions: () => {
            throw new Error("boom")
          },
        },
      },
    }),
  )

  failing.subscribe({ next() {}, error() {}, complete() {} })
  persistCheckpoints(failing, target.options)
  failing.start().send({ type: "BOOM" })
  expect(failing.getSnapshot().status).toBe("error")
  expect(target.cleared).toBe(1)
  expect(target.errors).toEqual([])
})

it("routes save, clear and checkpoint failures to onError without disturbing the actor", () => {
  const errors: unknown[] = []
  const actor = createActor(machine)
  const failure = new Error("disk full")

  persistCheckpoints(actor, {
    save: () => {
      throw failure
    },
    clear: () => {
      throw failure
    },
    onError: (error) => errors.push(error),
  })
  actor.start().send({ type: "INC" })
  actor.send({ type: "FINISH" })
  expect(actor.getSnapshot().status).toBe("done")
  expect(errors).toEqual([failure, failure, failure])

  const unversioned = createActor(
    setup({ types: {} as { events: { type: "X" } } }).createMachine({
      id: "unversioned",
    }),
  )

  expect(() => persistCheckpoints(unversioned, { save: () => {} })).toThrow(
    /machine has no version/,
  )
})

it("serializes asynchronous saves and writes only the latest state behind a slow one", async () => {
  const actor = createActor(machine)
  const started: number[] = []
  const releases: (() => void)[] = []
  const errors: unknown[] = []

  persistCheckpoints(actor, {
    save: (checkpoint) => {
      started.push((checkpoint.state.context as { count: number }).count)

      return new Promise<void>((resolve) => releases.push(resolve))
    },
    onError: (error) => errors.push(error),
  })
  actor.start()
  actor.send({ type: "INC" })
  actor.send({ type: "INC" })
  expect(started).toEqual([0])

  releases.shift()!()
  await Promise.resolve()
  await Promise.resolve()
  expect(started).toEqual([0, 2])
  releases.shift()!()
  await Promise.resolve()
  expect(errors).toEqual([])
  actor.stop()
})

it("reports rejected asynchronous saves and keeps persisting", async () => {
  const actor = createActor(machine)
  const errors: unknown[] = []
  const failure = new Error("offline")
  let attempts = 0

  persistCheckpoints(actor, {
    save: async () => {
      if (++attempts === 1) throw failure
    },
    onError: (error) => errors.push(error),
  })
  actor.start()
  await Promise.resolve()
  await Promise.resolve()
  expect(errors).toEqual([failure])
  actor.send({ type: "INC" })
  expect(attempts).toBe(2)
  actor.stop()
})

it("never lets a later coalesced save outlive the done clear", async () => {
  const actor = createActor(machine)
  const order: string[] = []
  const releases: (() => void)[] = []

  persistCheckpoints(actor, {
    save: () => {
      order.push("save")

      return new Promise<void>((resolve) => releases.push(resolve))
    },
    clear: () => {
      order.push("clear")
    },
  })
  actor.start()
  actor.send({ type: "INC" })
  actor.send({ type: "FINISH" })
  releases.shift()!()
  await Promise.resolve()
  await Promise.resolve()
  expect(order).toEqual(["save", "clear"])
})

it("rejects objects that are not runtime actors", () => {
  expect(() =>
    persistCheckpoints({} as ReturnType<typeof createActor>, { save() {} }),
  ).toThrow(TypeError)
})
