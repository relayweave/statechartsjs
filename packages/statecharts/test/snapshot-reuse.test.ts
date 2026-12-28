import { expect, it } from "vitest"
import {
  assign,
  createActor,
  createMachine,
  fromCallback,
  initialTransition,
  setup,
  transition,
} from "../src/index.js"

const editor = setup({
  types: {} as {
    context: { title: string }
    events:
      | { type: "EDIT"; title: string }
      | { type: "SUBMIT" }
      | { type: "NOTE" }
      | { type: "CANCEL" }
  },
}).createMachine({
  context: { title: "" },
  initial: "drafting",
  states: {
    drafting: {
      tags: "editable",
      meta: { label: "Draft" },
      on: {
        EDIT: {
          actions: assign(({ event }) => ({ title: event.title })),
        },
        SUBMIT: {
          guard: ({ context }) => context.title !== "",
          target: "review",
        },
        NOTE: { actions: () => {} },
      },
    },
    review: {
      initial: "pending",
      states: { pending: { on: { CANCEL: "#done" } } },
      on: { SUBMIT: undefined },
    },
    done: { id: "done", type: "final" },
  },
})

it("keeps the snapshot and notifies no one when an event changes nothing", () => {
  const actor = createActor(editor).start()
  const seen: unknown[] = []

  actor.subscribe((snapshot) => seen.push(snapshot))
  const initial = actor.getSnapshot()

  actor.send({ type: "SUBMIT" }) // guard rejects
  actor.send({ type: "NOTE" }) // targetless, no assignment
  actor.send({ type: "CANCEL" }) // no state handles it

  expect(actor.getSnapshot()).toBe(initial)
  expect(seen).toEqual([initial])

  actor.send({ type: "EDIT", title: "Plan" })
  const edited = actor.getSnapshot()

  expect(edited).not.toBe(initial)
  expect(edited.context.title).toBe("Plan")
  expect(seen).toEqual([initial, edited])
})

it("publishes when only the configuration changes and answers queries per configuration", () => {
  const actor = createActor(editor).start()

  actor.send({ type: "EDIT", title: "Plan" })
  const drafting = actor.getSnapshot()

  actor.send({ type: "SUBMIT" })
  const review = actor.getSnapshot()

  expect(review).not.toBe(drafting)
  expect(review.context).toBe(drafting.context)
  expect(drafting.matches("drafting")).toBe(true)
  expect(drafting.hasTag("editable")).toBe(true)
  expect(drafting.getMeta()).toEqual({ "machine.drafting": { label: "Draft" } })
  expect(review.value).toEqual({ review: "pending" })
  expect(review.matches({ review: "pending" })).toBe(true)
  expect(review.matches("drafting")).toBe(false)
  expect(review.hasTag("editable")).toBe(false)
  expect(Object.isFrozen(review.value)).toBe(true)

  actor.send({ type: "SUBMIT" }) // forbidden in review
  expect(actor.getSnapshot()).toBe(review)
  expect(actor.getSnapshot().can({ type: "CANCEL" })).toBe(true)
  expect(actor.getSnapshot().can({ type: "SUBMIT" })).toBe(false)

  actor.send({ type: "CANCEL" })
  expect(actor.getSnapshot().status).toBe("done")
})

it("returns the same snapshot from transition() when nothing changed, with the effects", () => {
  const [initial] = initialTransition(editor)
  const [same, effects] = transition(editor, initial, { type: "NOTE" })

  expect(same).toBe(initial)
  expect(effects.map((effect) => effect.type)).toContain("action")

  const [edited] = transition(editor, initial, { type: "EDIT", title: "x" })

  expect(edited).not.toBe(initial)
  expect(edited.context).toEqual({ title: "x" })
})

it("publishes a self-transition that restarts a service, even with equal content", () => {
  let starts = 0
  const machine = createMachine(
    {
      id: "poller",
      initial: "polling",
      states: {
        polling: {
          invoke: { src: "poll" },
          on: { RESTART: { target: "polling", reenter: true } },
        },
      },
    },
    {
      actors: {
        poll: fromCallback(() => {
          starts++

          return () => {}
        }),
      },
    },
  )
  const actor = createActor(machine).start()
  const seen: unknown[] = []

  actor.subscribe((snapshot) => seen.push(snapshot))
  actor.send({ type: "RESTART" })

  expect(starts).toBe(2)
  expect(seen).toHaveLength(2)
  expect(seen[1]).not.toBe(seen[0])
  actor.stop()
})

it("reaches the same configurations through history after the cache is warm", () => {
  const machine = createMachine({
    id: "player",
    initial: "on",
    states: {
      on: {
        initial: "a",
        states: {
          a: { on: { NEXT: "b" } },
          b: { on: { NEXT: "a" } },
          memory: { type: "history" },
        },
        on: { OFF: "off" },
      },
      off: { on: { ON: "on.memory" } },
    },
  })
  const actor = createActor(machine).start()

  for (let round = 0; round < 3; round++) {
    actor.send({ type: "NEXT" })
    const before = actor.getSnapshot().value

    actor.send({ type: "OFF" })
    expect(actor.getSnapshot().value).toBe("off")
    actor.send({ type: "ON" })
    expect(actor.getSnapshot().value).toEqual(before)
  }
})

it("re-enters remembered states when a history state is the default child", () => {
  const machine = createMachine({
    id: "player",
    initial: "on",
    states: {
      on: {
        initial: "memory",
        states: {
          a: { on: { NEXT: "b" } },
          b: { on: { NEXT: "a" } },
          memory: { type: "history", target: "a" },
        },
        on: { OFF: "off" },
      },
      off: { on: { ON: "on" } },
    },
  })
  const actor = createActor(machine).start()
  const values: unknown[] = []

  for (const type of ["NEXT", "OFF", "ON", "NEXT", "OFF", "ON", "OFF", "ON"]) {
    actor.send({ type })
    values.push(actor.getSnapshot().value)
  }

  expect(values).toEqual([
    { on: "b" },
    "off",
    { on: "b" },
    { on: "a" },
    "off",
    { on: "a" },
    "off",
    { on: "a" },
  ])
})

it("follows deep history as nested states change between visits", () => {
  const machine = createMachine({
    id: "editor",
    initial: "open",
    states: {
      open: {
        initial: "text",
        states: {
          text: {
            initial: "plain",
            states: {
              plain: { on: { STYLE: "bold" } },
              bold: { on: { STYLE: "plain" } },
            },
            on: { PREVIEW: "preview" },
          },
          preview: { on: { EDIT: "text" } },
          memory: { type: "history", history: "deep" },
        },
        on: { CLOSE: "closed" },
      },
      closed: { on: { REOPEN: "open.memory" } },
    },
  })
  const actor = createActor(machine).start()
  const visit = (...types: string[]): unknown => {
    for (const type of types) actor.send({ type })
    actor.send({ type: "CLOSE" })
    actor.send({ type: "REOPEN" })

    return actor.getSnapshot().value
  }

  expect(visit("STYLE")).toEqual({ open: { text: "bold" } })
  expect(visit()).toEqual({ open: { text: "bold" } })
  expect(visit("PREVIEW")).toEqual({ open: "preview" })
  expect(visit("EDIT", "STYLE")).toEqual({ open: { text: "bold" } })
  expect(visit("STYLE")).toEqual({ open: { text: "plain" } })
  expect(actor.getSnapshot().history).toEqual({
    "editor.open.memory": ["editor.open.text.plain"],
  })
})
