import { expect, it } from "vitest"
import {
  defaultViewState,
  formatViewState,
  parseViewState,
} from "../src/index.js"

it("round-trips complete view state through an encoded query", () => {
  const state = {
    ...defaultViewState,
    machine: "form flow",
    path: "happy-path",
    tab: "detours" as const,
    layers: {
      guards: false,
      disruptions: true,
      detours: false,
      parallel: true,
    },
    focus: true,
    scenario: "recording/one",
    step: 7,
    token: "chip" as const,
    trail: false,
  }

  expect(parseViewState(formatViewState(state))).toEqual(state)
})

it("tolerates malformed and unknown query parameters", () => {
  expect(
    parseViewState(
      "?tab=unknown&step=-1&focus=true&layers=wat&machine=%E0%A4%A&ignored=x&token=laser&trail=yes",
    ),
  ).toEqual(defaultViewState)
  expect(parseViewState("?machine=chosen&step=5")).toMatchObject({
    machine: "chosen",
    step: 5,
  })
})
