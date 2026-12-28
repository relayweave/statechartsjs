import { expect, it } from "vitest"
import {
  assign,
  createActor,
  createMachine,
  initialTransition,
  transition,
} from "../src/index.js"

const cases = (["pure", "actor"] as const).flatMap((source) =>
  (["same-id", "different-id", "provided"] as const).map((target) => ({
    source,
    target,
  })),
)

it.each(cases)(
  "rejects $source snapshots from a $target machine before evaluating its implementation",
  ({ source, target }) => {
    let reductions = 0
    const machine = createMachine<{ count: number }, { type: "INC" }>({
      id: "owner",
      context: { count: 1 },
      initial: "ready",
      states: {
        ready: {
          on: {
            INC: {
              actions: assign(({ context }) => ({ count: context.count + 1 })),
            },
          },
        },
      },
    })
    const other =
      target === "provided"
        ? machine.provide({})
        : createMachine<{ count: number }, { type: "INC" }>({
            id: target === "same-id" ? "owner" : "foreign",
            context: { count: 100 },
            initial: "ready",
            states: {
              ready: {
                on: {
                  INC: {
                    actions: assign(({ context }) => {
                      reductions++

                      return { count: context.count + 10 }
                    }),
                  },
                },
              },
            },
          })
    const actor = createActor(machine)
    const snapshot =
      source === "pure"
        ? initialTransition(machine)[0]
        : actor.start().getSnapshot()

    try {
      expect(() => transition(other, snapshot, { type: "INC" })).toThrow(
        /snapshot.*machine/,
      )
      expect(reductions).toBe(0)
      expect(snapshot.context.count).toBe(1)
      const [next] = transition(machine, snapshot, { type: "INC" })

      expect(next.context.count).toBe(2)
      expect(transition(machine, next, { type: "INC" })[0].context.count).toBe(
        3,
      )
    } finally {
      actor.stop()
    }
  },
)
