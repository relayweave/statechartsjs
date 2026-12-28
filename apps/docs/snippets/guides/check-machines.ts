//#region machine
import { assign, setup } from "@relayweave/statecharts"

export type PublishEvent =
  | { type: "APPROVE" }
  | { type: "EDIT" }
  | { type: "PUBLISH" }

export function createPublishMachine(options: { requireApproval: boolean }) {
  return setup({
    types: {} as {
      context: { approved: boolean }
      events: PublishEvent
    },
  }).createMachine({
    id: "publish",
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
            guard: ({ context }) =>
              !options.requireApproval || context.approved,
          },
        },
      },
      published: { type: "final" },
    },
  })
}
//#endregion machine

//#region check
import { defineCheck } from "@relayweave/statecharts/verification"

export const publishingRequiresApproval = (
  machine = createPublishMachine({ requireApproval: true }),
) =>
  defineCheck(machine, {
    name: "Publishing requires current approval",
    events: [{ type: "APPROVE" }, { type: "EDIT" }, { type: "PUBLISH" }],
    invariants: {
      "Published documents require approval": (snapshot) =>
        !snapshot.matches("published") || snapshot.context.approved,
    },
    bounds: { depth: 3, executions: 1000 },
  })

// src/publish.check.ts
export default publishingRequiresApproval()
//#endregion check

//#region service
import { fromPromise } from "@relayweave/statecharts"
import {
  checkMachine,
  serviceCases,
} from "@relayweave/statecharts/verification"

export const uploadLogic = fromPromise<{ id: string }, void>(async () => {
  throw new Error("Checks replace this implementation")
})

export const uploadMachine = setup({
  types: {} as { context: { id: string }; events: { type: "START" } },
  actors: { upload: uploadLogic },
}).createMachine({
  id: "upload",
  context: { id: "" },
  initial: "idle",
  states: {
    idle: { on: { START: "uploading" } },
    uploading: {
      invoke: {
        src: "upload",
        onDone: {
          target: "done",
          actions: assign(({ event }) => ({ id: event.output.id })),
        },
        onError: "failed",
      },
    },
    done: { type: "final" },
    failed: {},
  },
})

export const checkUpload = () =>
  checkMachine(uploadMachine, {
    name: "A finished upload has an id",
    events: [{ type: "START" }],
    services: [
      serviceCases(uploadLogic, {
        resolve: [{ id: "file-1" }],
        reject: ["Service unavailable"],
      }),
    ],
    invariants: {
      "Done means an id": (snapshot) =>
        !snapshot.matches("done") || snapshot.context.id !== "",
    },
    bounds: { depth: 3, executions: 1000 },
  })
//#endregion service
