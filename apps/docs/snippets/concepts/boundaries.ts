import {
  assign,
  event,
  payload,
  setup,
  type EventFrom,
} from "@relayweave/statecharts"

//#region boundary
export const formMachine = setup<{ context: { title: string } }>()({
  events: { EDIT: payload<{ title: string }>(), SUBMIT: event() },
}).createMachine({
  id: "form",
  context: { title: "" },
  on: {
    EDIT: { actions: assign(({ event: edit }) => ({ title: edit.title })) },
  },
})

export type FormEvent = EventFrom<typeof formMachine>

/** The runtime trusts its event types. Check data from outside before it gets here. */
export function parseFormEvent(input: unknown): FormEvent | null {
  if (typeof input !== "object" || input === null || !("type" in input)) {
    return null
  }

  if (input.type === "SUBMIT") return { type: "SUBMIT" }

  if (
    input.type === "EDIT" &&
    "title" in input &&
    typeof input.title === "string" &&
    input.title.length <= 200
  ) {
    return { type: "EDIT", title: input.title }
  }

  return null
}
//#endregion boundary

//#region immutability
export const cartMachine = setup<{ context: { items: string[] } }>()({
  events: { ADD: payload<{ item: string }>() },
}).createMachine({
  id: "cart",
  context: { items: [] },
  on: {
    ADD: {
      // Rejected by the compiler: context is deeply readonly. At runtime the
      // array is frozen, so the push throws and the actor fails.
      actions: ({ context, event: add }) => {
        // @ts-expect-error context arrays are readonly
        context.items.push(add.item)
      },
    },
  },
})

export const safeCartMachine = setup<{ context: { items: string[] } }>()({
  events: { ADD: payload<{ item: string }>() },
}).createMachine({
  id: "safeCart",
  context: { items: [] },
  on: {
    ADD: {
      actions: assign(({ context, event: add }) => ({
        items: [...context.items, add.item],
      })),
    },
  },
})
//#endregion immutability
