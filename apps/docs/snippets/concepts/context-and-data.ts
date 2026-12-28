//#region profile
import { assign, event, payload, setup } from "@relayweave/statecharts"

export const profileMachine = setup<{
  context: {
    name: string
    settings: { theme: "light" | "dark"; density: "comfortable" | "compact" }
    saves: number
  }
}>()({
  events: {
    RENAME: payload<{ name: string }>(),
    TOGGLE_THEME: event(),
    SAVE: event(),
    RESET: event(),
  },
}).createMachine({
  id: "profile",
  context: {
    name: "Ada",
    settings: { theme: "light", density: "comfortable" },
    saves: 0,
  },
  initial: "editing",
  states: {
    editing: {
      on: {
        // A function returns a patch. Keys you leave out keep their value.
        RENAME: {
          actions: assign(({ event: renamed }) => ({ name: renamed.name })),
        },
        // A nested change copies the object it changes.
        TOGGLE_THEME: {
          actions: assign(({ context }) => ({
            settings: {
              ...context.settings,
              theme: context.settings.theme === "light" ? "dark" : "light",
            },
          })),
        },
        // A map gives each key a value or a function of the same arguments.
        SAVE: {
          actions: assign({ saves: ({ context }) => context.saves + 1 }),
        },
        RESET: { actions: assign({ name: "Ada", saves: 0 }) },
      },
    },
  },
})
//#endregion profile

//#region invoice
import { createActor } from "@relayweave/statecharts"

export type Line = { sku: string; qty: number; price: number }

export const invoiceMachine = setup<{
  context: { customer: string; currency: "EUR" | "USD"; lines: readonly Line[] }
  input: { customer: string; currency?: "EUR" | "USD" }
  output: { customer: string; total: number }
}>()({
  events: { ADD_LINE: payload<{ line: Line }>(), SEND: event() },
}).createMachine({
  id: "invoice",
  context: ({ input }) => ({
    customer: input.customer,
    currency: input.currency ?? "EUR",
    lines: [],
  }),
  output: ({ context }) => ({
    customer: context.customer,
    total: context.lines.reduce((sum, line) => sum + line.qty * line.price, 0),
  }),
  initial: "draft",
  states: {
    draft: {
      on: {
        ADD_LINE: {
          actions: assign(({ context, event: added }) => ({
            lines: [...context.lines, added.line],
          })),
        },
        SEND: "sent",
      },
    },
    sent: { type: "final" },
  },
})

export function sendInvoice() {
  const actor = createActor(invoiceMachine, { input: { customer: "Acme" } })

  actor.start()
  actor.send({ type: "ADD_LINE", line: { sku: "A-1", qty: 2, price: 30 } })
  actor.send({ type: "SEND" })

  return actor.getSnapshot().output // { customer: "Acme", total: 60 }
}
//#endregion invoice

//#region mutation
export const tagMachine = setup<{ context: { tags: string[] } }>()({
  events: {
    ADD_WRONG: payload<{ tag: string }>(),
    ADD_RIGHT: payload<{ tag: string }>(),
  },
}).createMachine({
  context: { tags: [] },
  on: {
    // Wrong: TypeScript rejects it, and at runtime the array is frozen, so the
    // assignment throws and the actor fails.
    ADD_WRONG: {
      actions: assign(({ context, event: added }) => {
        // @ts-expect-error context arrays are readonly
        context.tags.push(added.tag)

        return {}
      }),
    },
    // Right: a new array. Earlier snapshots keep theirs.
    ADD_RIGHT: {
      actions: assign(({ context, event: added }) => ({
        tags: [...context.tags, added.tag],
      })),
    },
  },
})
//#endregion mutation

//#region factory
import { createMachine } from "@relayweave/statecharts"

export class Money {
  constructor(readonly cents: number) {}

  format(): string {
    return `${(this.cents / 100).toFixed(2)}`
  }
}

// A static context is copied for every actor, and a copy would lose the class
// prototype (`price.format` would not exist), so this throws when the machine is
// created and points to a factory.
export function staticPrice() {
  return createMachine<{ price: Money }>({
    context: { price: new Money(500) },
  })
}

// A factory builds fresh values for every actor, so instances stay intact.
export const factoryPrice = createMachine<{ price: Money }>({
  context: () => ({ price: new Money(500) }),
})
//#endregion factory

//#region validate
import type { EventFrom } from "@relayweave/statecharts"

export function isLine(value: unknown): value is Line {
  if (typeof value !== "object" || value === null) return false
  const line = value as Record<string, unknown>

  return (
    typeof line.sku === "string" &&
    Number.isInteger(line.qty) &&
    typeof line.price === "number" &&
    Number.isFinite(line.price)
  )
}

/** The boundary: untrusted data is checked here, before it becomes an event. */
export function addLineFromRequest(
  actor: { send(event: EventFrom<typeof invoiceMachine>): void },
  body: unknown,
): boolean {
  if (!isLine(body)) return false
  actor.send({ type: "ADD_LINE", line: body })

  return true
}
//#endregion validate
