import { expectTypeOf } from "vitest"
import {
  assign,
  createActor,
  event,
  fromPromise,
  payload,
  setup,
} from "../src/index.js"

type Context = { count: number; data: { target: string } }

export function checkedRelativeTargets(): void {
  const author = setup<{ context: Context }>()({
    events: {
      RETRY: event(),
      NEXT: event(),
      EDIT: payload<{ count: number }>(),
    },
    actors: { save: fromPromise(async () => "receipt") },
    guards: { allowed: ({ context }) => context.count >= 0 },
    delays: { wait: 10 },
  })
  const machine = author.createMachine({
    id: "chart",
    context: { count: 0, data: { target: "" } },
    initial: "editing",
    on: { RETRY: ".editing.form" },
    states: {
      editing: {
        initial: "form",
        on: { RETRY: ".form" },
        onDone: "saving",
        states: {
          form: {
            on: {
              NEXT: "review",
              EDIT: {
                actions: assign(({ event: message }) => ({
                  count: message.count,
                })),
              },
            },
          },
          review: {
            on: {
              RETRY: [
                { guard: "allowed", target: "form" },
                { target: "#receipt" },
              ],
            },
          },
          memory: { type: "history", target: "form" },
        },
      },
      saving: {
        invoke: {
          src: "save",
          onDone: {
            target: "done",
            actions: ({ event: message }) => {
              expectTypeOf(message.output).toEqualTypeOf<string>()
            },
          },
          onError: "editing.form",
        },
        after: { wait: "failed" },
      },
      failed: {
        always: { guard: "allowed", target: "saving" },
        on: {
          RETRY: "saving",
          NEXT: undefined,
          EDIT: {
            actions: assign(({ event: message }) => ({ count: message.count })),
          },
        },
      },
      done: { id: "receipt", type: "final" },
    },
  })
  const actor = createActor(machine)

  actor.send({ type: "EDIT", count: 1 })
  // @ts-expect-error target constraints must not widen event payloads
  actor.send({ type: "EDIT" })

  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "failed",
    // @ts-expect-error empty target objects are invalid, not targetless transitions
    states: { failed: { on: { RETRY: { target: "" } } }, saving: {} },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "failed",
    // @ts-expect-error misspelled siblings are not valid targets
    states: { failed: { on: { RETRY: { target: "savng" } } }, saving: {} },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "failed",
    // @ts-expect-error shorthand targets have the same nonempty/path contract
    states: { failed: { on: { RETRY: "" } } },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "failed",
    // @ts-expect-error every target in a multi-target transition must exist
    states: { failed: { on: { RETRY: { target: ["failed", "missing"] } } } },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "failed",
    // @ts-expect-error every ordered alternative keeps its target contract
    states: { failed: { on: { RETRY: ["failed", "missing"] } } },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "failed",
    // @ts-expect-error invocation arrays cannot bypass completion target checks
    states: { failed: { invoke: [{ src: "save", onDone: "missing" }] } },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    // @ts-expect-error initial must identify a direct child
    initial: "missing",
    states: { ready: {} },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "ready",
    // @ts-expect-error descendant targets cannot jump out of their source scope
    states: { ready: { on: { RETRY: ".done" } }, done: {} },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "editing",
    states: {
      // @ts-expect-error nested sibling paths resolve relative to the parent, not the root
      editing: { initial: "form", states: { form: { on: { RETRY: "done" } } } },
      done: {},
    },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "ready",
    // @ts-expect-error eventless transitions use the same target scope
    states: { ready: { always: { target: "missing" } } },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "ready",
    // @ts-expect-error timed transitions use the same target scope
    states: { ready: { after: { wait: "missing" } } },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "ready",
    // @ts-expect-error invocation completion targets are checked
    states: { ready: { invoke: { src: "save", onDone: "missing" } } },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "ready",
    // @ts-expect-error invocation error targets are checked
    states: { ready: { invoke: { src: "save", onError: "missing" } } },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "ready",
    states: {
      // @ts-expect-error state completion targets are checked against the parent's scope
      ready: { initial: "child", states: { child: {} }, onDone: "missing" },
    },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "ready",
    states: {
      ready: {
        initial: "child",
        // @ts-expect-error history defaults use the history node's relative scope
        states: { child: {}, memory: { type: "history", target: "missing" } },
      },
    },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "ready",
    // @ts-expect-error the target constraint must not admit unknown events
    states: { ready: { on: { UNKNOWN: "ready" } } },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "ready",
    // @ts-expect-error the target constraint must not admit unknown transition fields
    states: { ready: { on: { RETRY: { target: "ready", unexpected: true } } } },
  })
  author.createMachine({
    context: { count: 0, data: { target: "" } },
    initial: "ready",
    states: {
      ready: {
        on: {
          RETRY: {
            target: "ready",
            // @ts-expect-error target typing must preserve reducer/context validation
            actions: assign(() => ({ count: "wrong" })),
          },
        },
      },
    },
  })
}

export function checkedTargetScopeEdgeCases(): void {
  setup({}).createMachine({
    type: "parallel",
    on: { GO: { target: ["left.done", "right.done"] } },
    states: {
      left: { initial: "idle", states: { idle: {}, done: { type: "final" } } },
      right: { initial: "idle", states: { idle: {}, done: { type: "final" } } },
    },
  })
  setup({}).createMachine({
    initial: "0",
    states: { 0: { on: { GO: "1" } }, 1: {} },
  })
  setup({}).createMachine({
    initial: "a",
    states: { a: { on: { GO: { target: [] } } } },
  })
  setup<{ context: { count: number } }>()({}).createMachine({
    context: { count: 0 },
    initial: "loading",
    states: {
      loading: {
        invoke: {
          src: fromPromise(() => 1),
          onDone: {
            target: "done",
            actions: assign(({ context }) => ({ count: context.count + 1 })),
          },
        },
      },
      done: {},
    },
  })
}
