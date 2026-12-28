import {
  checkMachine,
  formatVerificationReport,
} from "@relayweave/statecharts/verification"
import { expect, test } from "vitest"
import publishCheck, {
  checkUpload,
  createPublishMachine,
  publishingRequiresApproval,
} from "./check-machines"

test("the guarded machine satisfies the requirement within its bounds", async () => {
  const report = await publishCheck.run()

  expect(report.status).toBe("bounded")
  expect(report.checked).toEqual(["Published documents require approval"])
  expect(report.scope.depth).toBe(3)
  expect(report.explored).toBeGreaterThan(0)
  expect(report.explored).toBeLessThanOrEqual(1000)
})

test("removing the guard produces the shortest counterexample", async () => {
  const broken = publishingRequiresApproval(
    createPublishMachine({ requireApproval: false }),
  )
  const report = await broken.run()

  expect(report.status).toBe("violated")
  expect(report.counterexample?.rule).toBe(
    "Published documents require approval",
  )
  const steps = report.counterexample!.frames.flatMap((frame) =>
    frame.step?.type === "event" ? [frame.step.event.type] : [],
  )

  // Entering `reviewed` needs APPROVE; EDIT clears the approval; PUBLISH then slips through.
  expect(steps).toEqual(["APPROVE", "EDIT", "PUBLISH"])
  expect(formatVerificationReport(report)).toContain(
    "Published documents require approval",
  )
})

test("a budget that runs out is incomplete, never a pass", async () => {
  const report = await checkMachine(
    createPublishMachine({ requireApproval: true }),
    {
      name: "Tiny budget",
      events: [{ type: "APPROVE" }, { type: "EDIT" }, { type: "PUBLISH" }],
      invariants: { always: () => true },
      bounds: { depth: 3, executions: 2 },
    },
  )

  expect(report.status).toBe("incomplete")
  expect(report.reason).toBeTruthy()
})

test("service cases drive both outcomes without running the real service", async () => {
  const report = await checkUpload()

  expect(report.status).toBe("bounded")
  expect(report.scope.services).toBe(1)
})

test("a service with no declared cases is incomplete", async () => {
  const { uploadMachine } = await import("./check-machines")
  const report = await checkMachine(uploadMachine, {
    name: "No cases",
    events: [{ type: "START" }],
    invariants: { ok: () => true },
    bounds: { depth: 3, executions: 100 },
  })

  expect(report.status).toBe("incomplete")
})
