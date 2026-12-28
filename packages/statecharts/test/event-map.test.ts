import { expect, it } from "vitest"
import {
  assign,
  createActor,
  event,
  fromPromise,
  payload,
  setup,
} from "../src/index.js"
import { checkMachine, serviceCases } from "../src/verification.js"

const invalid = (options: unknown) => Reflect.apply(setup, undefined, [options])

it("runs mapped events, extension/provision and verification against one machine contract", async () => {
  const save = fromPromise<string, string>(
    async ({ input }) => `saved:${input}`,
  )
  const machine = setup({
    types: {} as { context: { title: string; receipt: string } },
    events: { EDIT: payload<{ title: string }>(), SAVE: event() },
    actors: { save },
  })
    .extend({
      actions: {
        edit: assign(({ event: message }) =>
          message.type === "EDIT" ? { title: message.title } : {},
        ),
      },
      guards: { valid: ({ context }) => context.title.length > 0 },
    })
    .createMachine({
      id: "event-map-save",
      context: { title: "", receipt: "" },
      initial: "editing",
      states: {
        editing: {
          on: {
            EDIT: { actions: "edit" },
            SAVE: { target: "saving", guard: "valid" },
          },
        },
        saving: {
          invoke: {
            src: "save",
            input: ({ context }) => context.title,
            onDone: {
              target: "saved",
              actions: assign(({ event: message }) => ({
                receipt: message.output,
              })),
            },
          },
        },
        saved: { type: "final" },
      },
    })
  const actor = createActor(
    machine.provide({
      actors: {
        save: fromPromise<string, string>(
          async ({ input }) => `provided:${input}`,
        ),
      },
    }),
  ).start()

  actor.send({ type: "SAVE" })
  expect(actor.getSnapshot().matches("editing")).toBe(true)
  actor.send({ type: "EDIT", title: "Release" })
  actor.send({ type: "SAVE" })
  await Promise.resolve()
  expect(actor.getSnapshot().context).toEqual({
    title: "Release",
    receipt: "provided:Release",
  })
  expect(actor.getSnapshot().status).toBe("done")
  const report = await checkMachine(machine, {
    name: "Mapped review/save",
    events: [{ type: "EDIT", title: "Release" }, { type: "SAVE" }],
    services: [serviceCases(save, { resolve: ["verified"] })],
    invariants: {
      "Saving has a title": (snapshot) =>
        !snapshot.matches("saving") || snapshot.context.title.length > 0,
    },
    bounds: { depth: 3, executions: 100 },
  })

  expect(report.status).toBe("bounded")
})

it("rejects malformed or conflicting event declarations at the setup boundary", () => {
  expect(() => invalid({ events: {} })).toThrow(/setup.events.*nonempty/)
  expect(() => invalid({ events: { EDIT: {} } })).toThrow(
    /setup.events.EDIT.*payload/,
  )
  expect(() => invalid({ events: { "": event() } })).toThrow(
    /application event name/,
  )
  expect(() =>
    invalid({ events: { "relayweave.done.actor.save": event() } }),
  ).toThrow(/application event name/)
  expect(() =>
    invalid({ events: { EDIT: event() }, types: { events: undefined } }),
  ).toThrow(/not both/)
})
