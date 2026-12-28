//#region targets
import { event, setup } from "@relayweave/statecharts"

export const wizardMachine = setup()({
  events: { NEXT: event(), SKIP: event(), BACK: event(), ABORT: event() },
}).createMachine({
  id: "wizard",
  initial: "account",
  states: {
    account: {
      initial: "email",
      on: { SKIP: ".password" }, // ".password": a child of the source, `account`
      states: {
        email: { on: { NEXT: "password" } }, // "password": a sibling of `email`
        password: {
          on: {
            NEXT: "#plan", // "#plan": the state whose `id` is "plan"
            ABORT: "#wizard.aborted", // "#wizard.aborted": its full path
          },
        },
      },
    },
    plan: {
      id: "plan",
      on: { BACK: "account.password" }, // a dotted path through a sibling
    },
    aborted: { type: "final" },
  },
})
//#endregion targets

//#region guards
import { assign } from "@relayweave/statecharts"

export const checkoutMachine = setup<{ context: { total: number } }>()({
  events: { ADD: event(), CHECKOUT: event(), BACK: event() },
}).createMachine({
  id: "checkout",
  context: { total: 0 },
  initial: "cart",
  states: {
    cart: {
      on: {
        ADD: {
          actions: assign(({ context }) => ({ total: context.total + 40 })),
        },
        CHECKOUT: [
          {
            guard: ({ context }) => context.total >= 100,
            target: "freeShipping",
          },
          {
            guard: ({ context }) => context.total > 0,
            target: "standardShipping",
          },
        ],
      },
    },
    freeShipping: { on: { BACK: "cart" } },
    standardShipping: { on: { BACK: "cart" } },
  },
})
//#endregion guards

//#region lifecycle
export const sessionMachine = setup<{
  context: {
    sessionEntered: number
    sessionExited: number
    stepEntered: number
    touches: number
  }
}>()({
  events: {
    TOUCH: event(),
    NEXT: event(),
    RESTART: event(),
    REENTER: event(),
  },
}).createMachine({
  id: "session",
  context: { sessionEntered: 0, sessionExited: 0, stepEntered: 0, touches: 0 },
  initial: "active",
  states: {
    active: {
      initial: "step1",
      entry: assign(({ context }) => ({
        sessionEntered: context.sessionEntered + 1,
      })),
      exit: assign(({ context }) => ({
        sessionExited: context.sessionExited + 1,
      })),
      on: {
        // No target: run the action, change nothing else.
        TOUCH: {
          actions: assign(({ context }) => ({ touches: context.touches + 1 })),
        },
        // Target is the source itself: its children restart, it does not.
        RESTART: "active",
        // Same target, but the source itself exits and enters too.
        REENTER: { target: "active", reenter: true },
      },
      states: {
        step1: {
          entry: assign(({ context }) => ({
            stepEntered: context.stepEntered + 1,
          })),
          on: { NEXT: "step2" },
        },
        step2: {
          entry: assign(({ context }) => ({
            stepEntered: context.stepEntered + 1,
          })),
        },
      },
    },
  },
})
//#endregion lifecycle

//#region forbidden
export const uploadMachine = setup()({
  events: {
    START: event(),
    FINISH: event(),
    COMPLETE: event(),
    CANCEL: event(),
  },
}).createMachine({
  id: "upload",
  initial: "idle",
  on: { CANCEL: "cancelled" }, // a root handler: the fallback for every state
  states: {
    idle: { on: { START: "uploading" } },
    uploading: { on: { FINISH: "finalizing" } },
    finalizing: {
      on: {
        COMPLETE: "complete",
        CANCEL: undefined, // explicitly forbidden: the root handler never runs
      },
    },
    complete: { type: "final" },
    cancelled: { type: "final" },
  },
})
//#endregion forbidden

//#region wildcard
export const kioskMachine = setup<{ context: { ignored: number } }>()({
  events: { START: event(), BROWSE: event(), RESET: event() },
}).createMachine({
  id: "kiosk",
  context: { ignored: 0 },
  initial: "welcome",
  on: { RESET: "welcome" },
  states: {
    welcome: {
      on: {
        START: "browsing",
        "*": {
          actions: assign(({ context }) => ({ ignored: context.ignored + 1 })),
        },
      },
    },
    browsing: { on: { BROWSE: { actions: assign({ ignored: 0 }) } } },
  },
})
//#endregion wildcard

//#region eventless
import { raise } from "@relayweave/statecharts"

export const intakeMachine = setup<{
  context: { priority: number; audited: boolean }
}>()({
  events: { BUMP: event(), SUBMIT: event(), AUDIT: event(), BACK: event() },
}).createMachine({
  id: "intake",
  context: { priority: 0, audited: false },
  initial: "waiting",
  states: {
    waiting: {
      entry: assign({ priority: 0, audited: false }),
      on: {
        BUMP: {
          actions: assign(({ context }) => ({
            priority: context.priority + 4,
          })),
        },
        SUBMIT: { target: "triage", actions: raise({ type: "AUDIT" }) },
      },
    },
    triage: {
      // No event needed: the machine leaves `triage` before anyone can see it.
      always: [
        { guard: ({ context }) => context.priority >= 8, target: "urgent" },
        { target: "routine" },
      ],
    },
    urgent: {
      on: { AUDIT: { actions: assign({ audited: true }) }, BACK: "waiting" },
    },
    routine: {
      on: { AUDIT: { actions: assign({ audited: true }) }, BACK: "waiting" },
    },
  },
})
//#endregion eventless
