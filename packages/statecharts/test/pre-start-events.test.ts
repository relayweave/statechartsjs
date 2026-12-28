import { expect, it } from "vitest"
import { assign, createActor, createMachine, setup } from "../src/index.js"

const trail = () => {
  const log: string[] = []
  const machine = setup({
    types: {} as {
      context: { seen: readonly string[] }
      events: { type: "A" } | { type: "B" } | { type: "FINISH" }
    },
    actions: {
      log: ({ event }) => {
        log.push(event.type)
      },
    },
  }).createMachine({
    context: { seen: [] },
    entry: () => {
      log.push("entry")
    },
    initial: "running",
    states: {
      running: {
        on: {
          A: {
            actions: assign(({ context }) => ({
              seen: [...context.seen, "A"],
            })),
          },
          B: {
            actions: assign(({ context }) => ({
              seen: [...context.seen, "B"],
            })),
          },
          FINISH: "done",
        },
      },
      done: { type: "final" },
    },
  })

  return { log, machine }
}

it("queues events sent before start and delivers them in order after initial entry effects", () => {
  const { log, machine } = trail()
  const actor = createActor(machine)
  const published: (readonly string[])[] = []

  actor.subscribe((snapshot) => {
    published.push(snapshot.context.seen)
  })
  actor.send({ type: "A" })
  actor.send({ type: "B" })

  expect(actor.getSnapshot().can({ type: "A" })).toBe(true)
  expect(actor.getSnapshot().context.seen).toEqual([])
  expect(log).toEqual([])

  actor.start()

  expect(log).toEqual(["entry"])
  expect(actor.getSnapshot().context.seen).toEqual(["A", "B"])
  expect(published).toEqual([[], ["A"], ["A", "B"]])
})

it("drops queued events when the actor completes or stops before they could run", () => {
  const { machine } = trail()
  const stopped = createActor(machine)

  stopped.send({ type: "A" })
  stopped.stop()
  stopped.start()
  expect(stopped.getSnapshot().status).toBe("stopped")
  expect(stopped.getSnapshot().context.seen).toEqual([])

  const finished = createActor(machine)

  finished.send({ type: "FINISH" })
  finished.send({ type: "A" })
  finished.start()
  expect(finished.getSnapshot().status).toBe("done")
  expect(finished.getSnapshot().context.seen).toEqual([])
})

it("ignores sends to stopped, completed and failed actors", () => {
  const { machine } = trail()
  const stopped = createActor(machine).start().stop()
  const done = createActor(machine).start()
  const failing = createActor(
    createMachine({
      initial: "a",
      states: {
        a: {
          on: {
            BOOM: {
              actions: () => {
                throw new Error("boom")
              },
            },
          },
        },
      },
    }),
  )

  done.send({ type: "FINISH" })
  failing.subscribe({ next() {}, error() {}, complete() {} })
  failing.start().send({ type: "BOOM" })

  stopped.send({ type: "A" })
  done.send({ type: "A" })
  failing.send({ type: "BOOM" })

  expect(stopped.getSnapshot().context.seen).toEqual([])
  expect(done.getSnapshot().context.seen).toEqual([])
  expect(failing.getSnapshot().status).toBe("error")
})
