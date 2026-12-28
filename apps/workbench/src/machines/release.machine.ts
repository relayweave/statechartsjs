import { assign, setup } from "@relayweave/statecharts"
import { isRecord } from "../app.js"

export type ParallelContext = { checks: number }
export type ParallelEvent = { type: "RUN_CHECKS" } | { type: "RESET" }

export function decodeParallelContext(value: unknown): ParallelContext {
  if (
    !isRecord(value) ||
    typeof value.checks !== "number" ||
    !Number.isSafeInteger(value.checks) ||
    value.checks < 0
  ) {
    throw new Error("Invalid release root context in checkpoint.")
  }

  return { checks: value.checks }
}

export const releaseMachine = setup<{
  context: ParallelContext
  events: ParallelEvent
}>()({})
  .extend({
    actions: {
      countCheck: assign(({ context }) => ({
        checks: context.checks + 1,
      })),
      resetChecks: assign(() => ({ checks: 0 })),
    },
  })
  .createMachine({
    id: "release",
    version: "1.0.0",
    type: "parallel",
    context: { checks: 0 },
    states: {
      quality: {
        initial: "idle",
        states: {
          idle: {
            on: { RUN_CHECKS: { target: "running", actions: "countCheck" } },
          },
          running: { on: { RUN_CHECKS: "passed" } },
          passed: { type: "final" },
        },
      },
      approval: {
        initial: "pending",
        states: {
          pending: { on: { RUN_CHECKS: "approved" } },
          approved: { type: "final" },
        },
      },
    },
    on: {
      RESET: {
        target: [".quality.idle", ".approval.pending"],
        actions: "resetChecks",
      },
    },
  })
