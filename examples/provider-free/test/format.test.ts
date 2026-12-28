import { expect, it } from "vitest"
import { describeSnapshot } from "../src/format.js"

it("aligns state, title and receipt, and says when there is no receipt yet", () => {
  expect(
    describeSnapshot({
      value: "review",
      context: { title: "Ready", receipt: "" },
    }),
  ).toBe('review   title "Ready"            receipt none')
  expect(
    describeSnapshot({
      value: "done",
      context: { title: "Ready", receipt: "receipt:Ready" },
    }),
  ).toBe('done     title "Ready"            receipt receipt:Ready')
})
