//#region compound
import { assign, event, setup } from "@relayweave/statecharts"

export const orderMachine = setup<{
  context: { total: number; receipt: number | null }
}>()({
  events: { NEXT: event(), BACK: event(), PLACE: event(), CANCEL: event() },
}).createMachine({
  id: "order",
  context: { total: 120, receipt: null },
  initial: "checkout",
  states: {
    checkout: {
      initial: "address",
      // Handled for every child of `checkout` that does not handle CANCEL itself.
      on: { CANCEL: "cancelled" },
      // Runs when `checkout` reaches one of its own final children.
      onDone: {
        target: "confirmed",
        actions: assign(({ event: done }) => ({
          receipt: typeof done.output === "number" ? done.output : null,
        })),
      },
      states: {
        address: { on: { NEXT: "payment" } },
        payment: { on: { NEXT: "review", BACK: "address" } },
        review: { on: { PLACE: "placed", BACK: "payment" } },
        placed: {
          type: "final",
          output: ({ context }) => context.total,
        },
      },
    },
    confirmed: { type: "final" },
    cancelled: { type: "final" },
  },
})
//#endregion compound

//#region parallel
export const editorMachine = setup()({
  events: {
    EDIT: event(),
    SAVE: event(),
    DISCONNECT: event(),
    RECONNECT: event(),
    PANIC: event(),
  },
}).createMachine({
  id: "editor",
  type: "parallel",
  states: {
    document: {
      initial: "clean",
      states: {
        clean: { on: { EDIT: "dirty" } },
        dirty: { on: { SAVE: "clean", PANIC: "clean" } },
      },
    },
    connection: {
      initial: "online",
      states: {
        online: { on: { DISCONNECT: "offline", PANIC: "offline" } },
        offline: { on: { RECONNECT: "online" } },
      },
    },
  },
})
//#endregion parallel

//#region parallelDone
export const releaseMachine = setup()({
  events: { BUILD_PASSED: event(), REVIEW_APPROVED: event() },
}).createMachine({
  id: "release",
  initial: "preparing",
  states: {
    preparing: {
      type: "parallel",
      // Runs once every region is in a final state.
      onDone: "ready",
      states: {
        build: {
          initial: "running",
          states: {
            running: { on: { BUILD_PASSED: "passed" } },
            passed: { type: "final" },
          },
        },
        review: {
          initial: "waiting",
          states: {
            waiting: { on: { REVIEW_APPROVED: "approved" } },
            approved: { type: "final" },
          },
        },
      },
    },
    ready: { type: "final" },
  },
})
//#endregion parallelDone

//#region history
export const readerMachine = setup()({
  events: {
    EDIT: event(),
    NEXT: event(),
    PAUSE: event(),
    RESUME: event(),
    RESUME_DEEP: event(),
    RESTART: event(),
  },
}).createMachine({
  id: "reader",
  initial: "working",
  states: {
    working: {
      initial: "reading",
      on: { PAUSE: "paused" },
      states: {
        reading: { on: { EDIT: "editing" } },
        editing: {
          initial: "title",
          states: { title: { on: { NEXT: "body" } }, body: {} },
        },
        // Pseudostates: entering one enters what `working` last had.
        recent: { type: "history", history: "shallow" },
        exact: { type: "history", history: "deep" },
      },
    },
    paused: {
      on: {
        RESUME: "working.recent",
        RESUME_DEEP: "working.exact",
        RESTART: "working",
      },
    },
  },
})
//#endregion history

//#region typed-matches
import { createActor } from "@relayweave/statecharts"

export const orderSnapshot = createActor(orderMachine).getSnapshot()

orderSnapshot.matches("checkout") // the parent, and any of its children
orderSnapshot.matches("checkout.address")
orderSnapshot.matches({ checkout: "address" })
// @ts-expect-error `address` is a child of `checkout`, not a top-level state
orderSnapshot.matches("address")
// @ts-expect-error there is no `checkout.adress`
orderSnapshot.matches("checkout.adress")
//#endregion typed-matches
