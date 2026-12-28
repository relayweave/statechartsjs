import { expectTypeOf } from "vitest"
import {
  assign,
  createActor,
  event,
  payload,
  setup,
  transition,
  initialTransition,
} from "../src/index.js"
import type { EventFrom } from "../src/index.js"
import { defineCheck } from "../src/verification.js"

interface Draft {
  title: string
  email: string
}

export function checkedEventMapContracts(): void {
  const author = setup({
    types: {} as {
      context: { draft: Draft; receipt: string }
      input: { title: string }
      output: string
    },
    events: {
      EDIT: payload<Draft>(),
      REVIEW: event(),
      SAVE: payload<{ operationId: string }>(),
      OPTIONAL: payload<{ note?: string }>(),
    },
    guards: {
      canSave: ({ context, event: message }) => {
        expectTypeOf(context.receipt).toEqualTypeOf<string>()

        if (message.type === "SAVE")
          expectTypeOf(message.operationId).toEqualTypeOf<string>()

        return true
      },
    },
  }).extend({
    actions: {
      record: assign(({ event: message }) => {
        if (message.type === "SAVE") return { receipt: message.operationId }

        return {}
      }),
    },
  })
  const machine = author.createMachine({
    context: ({ input }) => ({
      draft: { title: input.title, email: "" },
      receipt: "",
    }),
    output: ({ context }) => context.receipt,
    on: {
      EDIT: {
        actions: assign(({ context, event: message }) => {
          expectTypeOf(context.draft).toEqualTypeOf<Readonly<Draft>>()
          expectTypeOf(message.title).toEqualTypeOf<string>()
          expectTypeOf(message.email).toEqualTypeOf<string>()
          // @ts-expect-error an EDIT handler cannot read SAVE payloads
          void message.operationId

          return { draft: { title: message.title, email: message.email } }
        }),
      },
      SAVE: { guard: "canSave", actions: "record" },
      REVIEW: {
        actions: ({ event: message }) => {
          expectTypeOf(message.type).toEqualTypeOf<"REVIEW">()
          // @ts-expect-error payload-free events do not acquire arbitrary properties
          void message.title
        },
      },
    },
  })
  const actor = createActor(machine, { input: { title: "Draft" } })

  actor.send({ type: "EDIT", title: "Changed", email: "dev@example.com" })
  actor.send({ type: "REVIEW" })
  actor.send({ type: "SAVE", operationId: "save-1" })
  actor.send({ type: "OPTIONAL" })
  // @ts-expect-error required payload is inferred from its descriptor
  actor.send({ type: "SAVE" })
  // @ts-expect-error payload type is not widened by handlers or implementations
  actor.send({ type: "EDIT", title: 42, email: "dev@example.com" })
  // @ts-expect-error unknown events cannot enter through the event map
  actor.send({ type: "UNKNOWN" })
  // @ts-expect-error no string shorthand
  actor.send("REVIEW")
  // @ts-expect-error payload-free events reject extraneous literal payloads
  actor.send({ type: "REVIEW", operationId: "wrong" })
  // @ts-expect-error initial input stays required
  createActor(machine)
  const sent: EventFrom<typeof machine> = {
    type: "SAVE",
    operationId: "save-2",
  }
  const accepted: EventFrom<typeof actor> = sent

  expectTypeOf(accepted).toEqualTypeOf<
    { readonly type: "SAVE" } & { operationId: string }
  >()
  const provided = machine.provide({
    actions: {
      record: assign(({ event: message }) =>
        message.type === "SAVE" ? { receipt: message.operationId } : {},
      ),
    },
  })

  // @ts-expect-error provision cannot erase payload requirements
  createActor(provided, { input: { title: "Draft" } }).send({ type: "SAVE" })
  const [initial] = initialTransition(machine, { title: "Draft" })

  transition(machine, initial, { type: "SAVE", operationId: "save-3" })
  // @ts-expect-error pure transitions retain event-map payload requirements
  transition(machine, initial, { type: "SAVE" })
  defineCheck(machine, {
    name: "Mapped events",
    inputs: [{ title: "Draft" }],
    events: [{ type: "SAVE", operationId: "save-4" }],
    invariants: {
      "Context is typed": ({ context }) => typeof context.receipt === "string",
    },
    bounds: { depth: 1, executions: 10 },
  })
  defineCheck(machine, {
    name: "Invalid mapped event",
    inputs: [{ title: "Draft" }],
    // @ts-expect-error verification uses the same required event payload
    events: [{ type: "SAVE" }],
    invariants: { valid: () => true },
    bounds: { depth: 1, executions: 10 },
  })
  author.createMachine({
    context: ({ input }) => ({
      draft: { title: input.title, email: "" },
      receipt: "",
    }),
    // @ts-expect-error misspelled handlers cannot add events to the declared map
    on: { SAVEE: {} },
  })
  // @ts-expect-error payloads cannot replace the event-name discriminator
  payload<{ type: "HIDDEN"; value: number }>()
  // @ts-expect-error payloads describe object fields, not primitives
  payload<number>()
  // @ts-expect-error payloads cannot be arrays
  payload<string[]>()
  // @ts-expect-error payload needs an explicit object payload type
  payload()
  const wide: Record<string, ReturnType<typeof event>> = { REVIEW: event() }

  // @ts-expect-error widened names cannot silently accept every string event
  setup({ events: wide })
  // @ts-expect-error empty event maps are not an untyped fallback
  setup({ events: {} })
  setup({
    // @ts-expect-error maps and handwritten event unions are mutually exclusive
    types: {} as { events: { type: "REVIEW" } },
    events: { REVIEW: event() },
  })
}
