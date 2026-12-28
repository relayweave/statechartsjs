import { assign, fromPromise, setup } from "@relayweave/statecharts"
import {
  checkMachine,
  defineCheck,
  defineScenario,
  replayCheck,
  serviceCases,
  type CheckOptions,
} from "@relayweave/statecharts/verification"

//#region check
export type PublishingContext = { approved: boolean }
export type PublishingEvent =
  | { type: "APPROVE" }
  | { type: "EDIT" }
  | { type: "PUBLISH" }

export function createPublishing(guarded: boolean) {
  return setup({
    types: {} as { context: PublishingContext; events: PublishingEvent },
  }).createMachine({
    context: { approved: false },
    initial: "editing",
    states: {
      editing: {
        on: {
          APPROVE: { target: "reviewed", actions: assign({ approved: true }) },
        },
      },
      reviewed: {
        on: {
          EDIT: { actions: assign({ approved: false }) },
          PUBLISH: {
            target: "published",
            guard: ({ context }) => !guarded || context.approved,
          },
        },
      },
      published: { type: "final" },
    },
  })
}

export function publishingOptions(
  bounds = { depth: 3, executions: 1000 },
): CheckOptions<PublishingContext, PublishingEvent, unknown, unknown> {
  return {
    name: "Publishing requires current approval",
    events: [{ type: "APPROVE" }, { type: "EDIT" }, { type: "PUBLISH" }],
    invariants: {
      "Published documents require approval": (snapshot) =>
        !snapshot.matches("published") || snapshot.context.approved,
    },
    bounds,
  }
}

// A `*.check.ts` file default-exports a definition like this one.
export const publishingCheck = defineCheck(
  createPublishing(true),
  publishingOptions(),
)
//#endregion check

//#region counterexample
export async function findAndReplay() {
  const machine = createPublishing(false) // the guard is missing
  const report = await checkMachine(machine, publishingOptions())
  const steps =
    report.counterexample?.frames.flatMap((frame) =>
      frame.step ? [frame.step] : [],
    ) ?? []
  const frames = await replayCheck(machine, publishingOptions(), steps)

  return { report, frames }
}
//#endregion counterexample

//#region services
export function createRequest(exitsOnCancel: boolean) {
  const request = fromPromise<number, { attempt: number }>(() => {
    throw new Error("Verification never runs this")
  })
  const machine = setup({
    types: {} as {
      context: { attempt: number; cancelled: boolean; receipt: number }
      events: { type: "START" } | { type: "CANCEL" }
    },
    actors: { request },
  }).createMachine({
    context: { attempt: 0, cancelled: false, receipt: 0 },
    initial: "idle",
    states: {
      idle: {
        on: {
          START: {
            target: "loading",
            actions: assign(({ context }) => ({
              attempt: context.attempt + 1,
              cancelled: false,
              receipt: 0,
            })),
          },
        },
      },
      loading: {
        invoke: {
          src: "request",
          input: ({ context }) => ({ attempt: context.attempt }),
          onDone: {
            target: "done",
            actions: assign(({ event: done }) => ({ receipt: done.output })),
          },
          onError: "idle",
        },
        on: {
          CANCEL: {
            ...(exitsOnCancel ? { target: "idle" } : {}),
            actions: assign({ cancelled: true }),
          },
        },
      },
      done: { type: "final" },
    },
  })

  return { request, machine }
}

export function checkCancellation(exitsOnCancel: boolean) {
  const { request, machine } = createRequest(exitsOnCancel)

  return checkMachine(machine, {
    name: "Cancelled requests cannot change the receipt",
    events: [{ type: "START" }, { type: "CANCEL" }],
    services: [
      serviceCases(request, { resolve: [7], reject: ["unavailable"] }),
    ],
    invariants: {
      "A cancelled request leaves the receipt unset": ({ context }) =>
        !context.cancelled || context.receipt === 0,
    },
    bounds: { depth: 5, executions: 3000 },
  })
}
//#endregion services

//#region scenario
export function retryScenario() {
  const { request, machine } = createRequest(true)

  return defineScenario(machine, {
    name: "Reject, then retry and succeed",
    services: [serviceCases(request, { resolve: [7], reject: ["offline"] })],
    steps: [
      { type: "event", event: { type: "START" } },
      { type: "reject", service: 0, outcome: 0 },
      { type: "event", event: { type: "START" } },
      { type: "resolve", service: 1, outcome: 0 },
    ],
  })
}
//#endregion scenario
