import { expect, it } from "vitest"
import { createMachine } from "../src/index.js"

it("rejects executable history/final fields instead of accepting inert behavior", () => {
  expect(() =>
    createMachine({
      initial: "p",
      states: {
        p: {
          initial: "a",
          states: { a: {}, memory: { type: "history", entry: () => {} } },
        },
      },
    }),
  ).toThrow(/states.p.states.memory.entry.*pseudostate/)
  expect(() =>
    createMachine({
      initial: "done",
      states: {
        done: { type: "final", after: { 1: "a" } },
        a: {},
      },
    }),
  ).toThrow(/states.done.after.*final states/i)
})

it("requires a history default when its parallel parent has no initial child", () => {
  expect(() =>
    createMachine({
      type: "parallel",
      states: {
        region: {},
        memory: { type: "history" },
      },
    }),
  ).toThrow(/memory.target.*default/)
})
