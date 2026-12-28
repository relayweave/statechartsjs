//#region order
import {
  assign,
  createActor,
  event,
  fromCallback,
  raise,
  setup,
} from "@relayweave/statecharts"

/** Every action records its label and the event that caused its step. */
const recorder =
  (log: string[]) => (label: string) => (args: { event: { type: string } }) => {
    log.push(`${label} (${args.event.type})`)
  }

export function createFlow(log: string[]) {
  const note = recorder(log)

  return setup<{ context: { submitted: number } }>()({
    events: { SUBMIT: event(), AUDIT: event(), PING: event() },
  }).createMachine({
    id: "flow",
    context: { submitted: 0 },
    initial: "editing",
    states: {
      editing: {
        initial: "draft",
        entry: note("enter editing"),
        exit: note("exit editing"),
        states: {
          draft: {
            entry: note("enter draft"),
            exit: note("exit draft"),
            on: {
              SUBMIT: {
                target: "#sending",
                actions: [
                  note("action 1"),
                  assign(({ context }) => ({
                    submitted: context.submitted + 1,
                  })),
                  raise({ type: "AUDIT" }),
                  note("action 2"),
                ],
              },
            },
          },
        },
      },
      sending: {
        id: "sending",
        initial: "routing",
        entry: note("enter sending"),
        exit: note("exit sending"),
        states: {
          routing: {
            entry: note("enter routing"),
            exit: note("exit routing"),
            always: { target: "waiting", actions: note("always") },
          },
          waiting: {
            entry: note("enter waiting"),
            on: {
              AUDIT: { actions: note("handle AUDIT") },
              PING: { actions: note("handle PING") },
            },
          },
        },
      },
    },
  })
}
//#endregion order

//#region plan
export function planBeforeEffects() {
  const log: string[] = []
  const machine = setup<{ context: { count: number } }>()({
    events: { GO: event(), NEXT: event() },
  }).createMachine({
    context: { count: 0 },
    initial: "a",
    states: {
      a: {
        on: {
          GO: {
            target: "b",
            actions: [
              ({ context }) =>
                log.push(`action before assign: ${context.count}`),
              assign({ count: 1 }),
              ({ context }) =>
                log.push(`action after assign: ${context.count}`),
              raise({ type: "NEXT" }),
            ],
          },
        },
      },
      b: {
        on: {
          NEXT: {
            guard: ({ context }) => {
              log.push(`guard NEXT: ${context.count}`)

              return true
            },
            target: "c",
          },
        },
      },
      c: {},
    },
  })

  createActor(machine).start().send({ type: "GO" })

  return log
}
//#endregion plan

//#region mailbox
export const toggleMachine = setup()({
  events: { GO: event(), BACK: event() },
}).createMachine({
  id: "toggle",
  initial: "a",
  states: { a: { on: { GO: "b" } }, b: { on: { BACK: "a" } } },
})

export function reentrantSend() {
  const actor = createActor(toggleMachine)
  const first: string[] = []
  const second: string[] = []

  actor.subscribe((snapshot) => {
    first.push(String(snapshot.value))

    // Queued: it runs after this event is fully processed and published.
    if (snapshot.matches("b")) actor.send({ type: "BACK" })
  })
  actor.subscribe((snapshot) => second.push(String(snapshot.value)))
  actor.start()
  actor.send({ type: "GO" })

  return { first, second }
}
//#endregion mailbox

//#region failure
export function createSaver(log: string[]) {
  const note = recorder(log)

  return setup<{ context: { saved: number } }>()({
    events: { SAVE: event() },
  }).createMachine({
    id: "saver",
    context: { saved: 0 },
    // The root owns a service: the actor releases it when the action fails.
    invoke: {
      src: fromCallback<never, void>(() => () => {
        log.push("service stopped")
      }),
    },
    initial: "editing",
    states: {
      editing: {
        on: {
          SAVE: {
            target: "saved",
            actions: [
              note("write to server"),
              assign(({ context }) => ({ saved: context.saved + 1 })),
              () => {
                throw new Error("quota exceeded")
              },
              note("never runs"),
            ],
          },
        },
      },
      saved: { entry: note("enter saved") },
    },
  })
}
//#endregion failure

//#region observe-failure
import type { UnhandledActorError } from "@relayweave/statecharts"

/** Handle a failure where you can act on it: an `error` callback on a subscriber. */
export function handleFailure(
  machine: ReturnType<typeof createSaver>,
  onFailure: (error: unknown) => void,
) {
  const actor = createActor(machine)

  actor.subscribe({ error: onFailure })

  return actor.start()
}

/**
 * With no `error` callback anywhere, the failure is reported to the host:
 * `globalThis.reportError` where it exists, else `console.error`. Pass
 * `reportError` to send it to your own logger instead.
 */
export function reportFailure(
  machine: ReturnType<typeof createSaver>,
  report: (error: UnhandledActorError) => void,
) {
  return createActor(machine, { reportError: report }).start()
}
//#endregion observe-failure

//#region frozen-context
export const cart = setup<{
  context: { items: string[] }
  events: { type: "ADD" } | { type: "ADD_WRONG" }
}>()({}).createMachine({
  id: "cart",
  context: { items: ["tea"] },
  initial: "open",
  states: {
    open: {
      on: {
        ADD_WRONG: {
          // Mutates the frozen context: the actor fails with a clear message.
          actions: ({ context }) => {
            ;(context.items as string[]).push("coffee")
          },
        },
        ADD: {
          actions: assign(({ context }) => ({
            items: [...context.items, "coffee"],
          })),
        },
      },
    },
  },
})
//#endregion frozen-context
