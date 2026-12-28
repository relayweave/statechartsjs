import { describe, expect, it } from "vitest"
import {
  assign,
  createActor,
  createMachine,
  initialTransition,
  parseGraph,
  transition,
} from "../src/index.js"

describe("independent statechart runtime", () => {
  it("plans entry assignment before start without executing imperative work", () => {
    const log: number[] = []
    const machine = createMachine<{ count: number }>({
      context: { count: 0 },
      entry: [
        assign(({ context }) => ({ count: context.count + 1 })),
        ({ context }) => {
          log.push(context.count)
        },
      ],
      initial: "ready",
      states: { ready: {} },
    })
    const actor = createActor(machine)

    expect(actor.getSnapshot().context).toEqual({ count: 1 })
    expect(log).toEqual([])
    actor.start()
    expect(log).toEqual([1])
  })

  it("keeps targetless transitions in place and captures action-time context", () => {
    const log: number[] = []
    const machine = createMachine<{ count: number }>({
      context: { count: 0 },
      initial: "ready",
      states: {
        ready: {
          on: {
            INC: {
              actions: [
                assign(({ context }) => ({ count: context.count + 1 })),
                ({ context }) => {
                  log.push(context.count)
                },
                assign(({ context }) => ({ count: context.count + 1 })),
              ],
            },
          },
        },
      },
    })
    const actor = createActor(machine).start()

    actor.send({ type: "INC" })
    expect(actor.getSnapshot().value).toEqual("ready")
    expect(actor.getSnapshot().context).toEqual({ count: 2 })
    expect(log).toEqual([1])
  })

  it("serializes nested sends through a FIFO mailbox", () => {
    let send: () => void

    const machine = createMachine<{ count: number }>({
      context: { count: 0 },
      initial: "ready",
      states: {
        ready: {
          on: {
            START: {
              actions: [
                () => {
                  send()
                },
                assign(({ context }) => ({ count: context.count + 1 })),
              ],
            },
            INC: {
              actions: assign(({ context }) => ({ count: context.count + 1 })),
            },
          },
        },
      },
    })
    const actor = createActor(machine).start()

    send = () => actor.send({ type: "INC" })
    actor.send({ type: "START" })
    expect(actor.getSnapshot().context).toEqual({ count: 2 })
  })

  it("creates isolated nested context and exposes a portable graph", () => {
    const machine = createMachine({
      context: { data: { values: [] as number[] } },
      initial: "idle",
      states: { idle: {} },
    })
    const first = createActor(machine).start()
    const second = createActor(machine).start()
    const left = first.getSnapshot().context.data.values as number[]

    expect(left).not.toBe(second.getSnapshot().context.data.values)
    expect(() => left.push(1)).toThrow(TypeError)
    expect(second.getSnapshot().context.data.values).toEqual([])
    expect(
      parseGraph(machine.getGraph()).nodes.map((node) => node.key),
    ).toEqual(["machine", "idle"])
  })

  it("runs initial/next pure plans without effects and matches live context", () => {
    const log: number[] = []
    const machine = createMachine<{ count: number }>({
      context: { count: 0 },
      entry: [
        assign(({ context }) => ({ count: context.count + 1 })),
        ({ context }) => {
          log.push(context.count)
        },
      ],
      on: {
        INC: {
          actions: [
            assign(({ context }) => ({ count: context.count + 1 })),
            ({ context }) => {
              log.push(context.count)
            },
          ],
        },
      },
    })
    const [initial] = initialTransition(machine)
    const [next] = transition(machine, initial, { type: "INC" })

    expect(initial.context.count).toBe(1)
    expect(next.context.count).toBe(2)
    expect(log).toEqual([])
    const actor = createActor(machine).start()

    actor.send({ type: "INC" })
    expect(actor.getSnapshot().context).toEqual(next.context)
    expect(log).toEqual([1, 2])
    actor.stop()
  })
})
