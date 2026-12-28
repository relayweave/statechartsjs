import { assign, event, payload, setup } from "@relayweave/statecharts"

export const reviewMachine = setup<{ context: { title: string } }>()({
  events: {
    EDIT: payload<{ title: string }>(),
    SUBMIT: event(),
    APPROVE: event(),
    REJECT: event(),
  },
}).createMachine({
  id: "review",
  context: { title: "" },
  initial: "drafting",
  states: {
    drafting: {
      on: {
        EDIT: {
          actions: assign(({ event: edit }) => ({ title: edit.title })),
        },
        SUBMIT: {
          guard: ({ context }) => context.title.trim().length > 0,
          target: "inReview",
        },
      },
    },
    inReview: {
      on: {
        APPROVE: "published",
        REJECT: "drafting",
      },
    },
    published: { type: "final" },
  },
})
