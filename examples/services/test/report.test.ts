import { expect, it } from "vitest"
import { formatPilotReport } from "../src/report.js"
import type { PilotReport } from "../src/report.js"

const report: PilotReport = {
  provider: "custom",
  validation: { state: "editing", message: "Title required", requests: 0 },
  failure: "Temporary save failure",
  states: ["editing", "saving", "restored:saved"],
  receipt: {
    operationId: "pilot-custom",
    title: "Draft",
    email: "owner@example.com",
    receipt: "receipt-1",
  },
  attempts: 2,
  commits: 1,
  requests: 3,
  navigation: { state: "away", receipt: null },
  lateDelivery: "rejected",
  terminalCheckpoint: "done",
}

it("prints one aligned, labelled line per observed fact", () => {
  expect(formatPilotReport(report)).toBe(
    [
      "HTTP pilot (custom service)",
      '  validation        "Title required" (state editing, 0 requests sent)',
      "  first save        failed: Temporary save failure",
      "  states            editing → saving → restored:saved",
      '  receipt           receipt-1 for "Draft" (operation pilot-custom)',
      "  server            3 requests, 1 commit",
      "  attempts          2",
      "  after leaving     state away, receipt none",
      "  late delivery     rejected",
      "  final checkpoint  done",
    ].join("\n"),
  )
})
