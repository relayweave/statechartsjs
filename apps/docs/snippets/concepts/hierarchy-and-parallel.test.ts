import {
  createActor,
  createMachine,
  type Clock,
  type Snapshot,
} from "@relayweave/statecharts"
import { expect, test } from "vitest"
import {
  orderSnapshot,
  editorMachine,
  orderMachine,
  readerMachine,
  releaseMachine,
} from "./hierarchy-and-parallel"

const valueOf = (actor: { getSnapshot(): { value: unknown } }) =>
  actor.getSnapshot().value

test("a state's kind follows its shape: children make it compound, `type` selects the rest", () => {
  const actor = createActor(orderMachine).start()

  expect(valueOf(actor)).toEqual({ checkout: "address" })
  expect(actor.getSnapshot().matches("checkout")).toBe(true)
  expect(actor.getSnapshot().matches("checkout.address")).toBe(true)
  expect(actor.getSnapshot().matches({ checkout: "address" })).toBe(true)
  // The compiler rejects `matches("address")`; a cast shows what would happen.
  const untyped: Pick<Snapshot, "matches"> = actor.getSnapshot()

  expect(untyped.matches("address")).toBe(false)
  // `active` lists every active state, ancestors included.
  expect(actor.getSnapshot().active).toHaveLength(3)
})

test("a parent handler is the fallback for every child that does not handle the event", () => {
  for (const advance of [0, 1, 2]) {
    const actor = createActor(orderMachine).start()

    for (let i = 0; i < advance; i++) actor.send({ type: "NEXT" })
    expect(actor.getSnapshot().can({ type: "CANCEL" })).toBe(true)
    actor.send({ type: "CANCEL" })
    expect(valueOf(actor)).toBe("cancelled")
    expect(actor.getSnapshot().status).toBe("done")
  }
})

test("moving between siblings keeps the parent active; leaving exits children first", () => {
  const log: string[] = []
  const note = (text: string) => () => {
    log.push(text)
  }

  const actor = createActor(
    createMachine({
      initial: "parent",
      states: {
        parent: {
          initial: "a",
          entry: note("parent+"),
          exit: note("parent-"),
          states: {
            a: { entry: note("a+"), exit: note("a-"), on: { NEXT: "b" } },
            b: { entry: note("b+"), exit: note("b-"), on: { LEAVE: "#out" } },
          },
        },
        out: { id: "out", entry: note("out+") },
      },
    }),
  ).start()

  expect(log).toEqual(["parent+", "a+"])
  log.length = 0
  actor.send({ type: "NEXT" })
  expect(log).toEqual(["a-", "b+"])
  log.length = 0
  actor.send({ type: "LEAVE" })
  expect(log).toEqual(["b-", "parent-", "out+"])
})

test("a compound state completes when it reaches a final child, and its output rides on the done event", () => {
  const actor = createActor(orderMachine).start()

  for (const type of ["NEXT", "NEXT"] as const) actor.send({ type })
  expect(valueOf(actor)).toEqual({ checkout: "review" })
  actor.send({ type: "PLACE" })
  // `placed` is left in the same step by the parent's onDone.
  expect(valueOf(actor)).toBe("confirmed")
  expect(actor.getSnapshot().context.receipt).toBe(120)
  expect(actor.getSnapshot().status).toBe("done")
})

test("the whole machine completes at a top-level final state, with its output", () => {
  const actor = createActor(
    createMachine({
      context: { n: 7 },
      output: ({ context }) => context.n,
      initial: "a",
      states: { a: { on: { END: "end" } }, end: { type: "final" } },
    }),
  ).start()

  expect(actor.getSnapshot().status).toBe("active")
  actor.send({ type: "END" })
  expect(actor.getSnapshot().status).toBe("done")
  expect(actor.getSnapshot().output).toBe(7)
})

test("the compiler enforces the structural rules", () => {
  expect(() =>
    createMachine({ initial: "a", states: { a: { initial: "x" } } }),
  ).toThrow(/initial "x" has no child state to start in/)
  expect(() =>
    createMachine({
      initial: "a",
      states: { a: { states: { x: {}, y: {} } } },
    }),
  ).toThrow(/compound state requires an initial child/)
  expect(() =>
    createMachine({
      initial: "a",
      states: { a: { type: "final", on: { GO: "a" } } },
    }),
  ).toThrow(/final states cannot handle events/)
  expect(() =>
    createMachine({
      initial: "a",
      onDone: "a",
      states: { a: {} },
    } as never),
  ).toThrow(/onDone belongs to a non-root compound or parallel state/)
  expect(() =>
    createMachine({ initial: "a", states: { a: { type: "parallel" } } }),
  ).toThrow(/parallel state needs regions/)
})

test("parallel regions hold one state each, and the value maps region to state", () => {
  const actor = createActor(editorMachine).start()

  expect(valueOf(actor)).toEqual({ document: "clean", connection: "online" })
  expect(actor.getSnapshot().matches({ connection: "online" })).toBe(true)
  expect(actor.getSnapshot().matches("document.clean")).toBe(true)
})

test("an event handled by two regions moves both in one step, one snapshot", () => {
  const actor = createActor(editorMachine).start()
  const seen: unknown[] = []

  actor.send({ type: "EDIT" })
  actor.subscribe((snapshot) => seen.push(snapshot.value))
  actor.send({ type: "PANIC" })
  expect(valueOf(actor)).toEqual({ document: "clean", connection: "offline" })
  expect(seen).toEqual([
    { document: "dirty", connection: "online" },
    { document: "clean", connection: "offline" },
  ])
})

test("an event only one region handles leaves the others alone", () => {
  const actor = createActor(editorMachine).start()

  actor.send({ type: "DISCONNECT" })
  expect(valueOf(actor)).toEqual({ document: "clean", connection: "offline" })
  expect(actor.getSnapshot().can({ type: "SAVE" })).toBe(false)
  actor.send({ type: "EDIT" })
  expect(valueOf(actor)).toEqual({ document: "dirty", connection: "offline" })
})

test("a handler on the parallel state runs only when no region handles the event", () => {
  const log: string[] = []
  const build = () =>
    createActor(
      createMachine({
        type: "parallel",
        on: {
          GO: {
            actions: () => {
              log.push("parent")
            },
          },
        },
        states: {
          a: {
            initial: "x",
            states: { x: { on: { GO: "y" } }, y: {} },
          },
          b: { initial: "x", states: { x: {} } },
        },
      }),
    ).start()

  const handled = build()

  handled.send({ type: "GO" })
  expect(log).toEqual([])
  expect(valueOf(handled)).toEqual({ a: "y", b: "x" })

  handled.send({ type: "GO" }) // region `a` is now in `y`, which ignores GO
  expect(log).toEqual(["parent"])
})

test("a forbidden handler blocks only its own region", () => {
  const actor = createActor(
    createMachine({
      type: "parallel",
      states: {
        left: { initial: "a", states: { a: { on: { GO: undefined } } } },
        right: { initial: "x", states: { x: { on: { GO: "y" } }, y: {} } },
      },
    }),
  ).start()

  actor.send({ type: "GO" })
  expect(valueOf(actor)).toEqual({ left: "a", right: "y" })
})

test("when regions disagree about leaving, the first in definition order wins", () => {
  const log: string[] = []
  const note = (text: string) => () => {
    log.push(text)
  }

  const actor = createActor(
    createMachine({
      initial: "work",
      states: {
        work: {
          type: "parallel",
          states: {
            a: {
              initial: "one",
              states: {
                one: { on: { GO: { target: "#outside", actions: note("a") } } },
              },
            },
            b: {
              initial: "one",
              states: {
                one: { on: { GO: { target: "two", actions: note("b") } } },
                two: {},
              },
            },
          },
        },
        outside: { id: "outside" },
      },
    }),
  ).start()

  actor.send({ type: "GO" })
  expect(valueOf(actor)).toBe("outside")
  expect(log).toEqual(["a"])
})

test("a parallel state completes only when every region is final", () => {
  const actor = createActor(releaseMachine).start()

  actor.send({ type: "BUILD_PASSED" })
  expect(valueOf(actor)).toEqual({
    preparing: { build: "passed", review: "waiting" },
  })
  expect(actor.getSnapshot().status).toBe("active")

  actor.send({ type: "REVIEW_APPROVED" })
  expect(valueOf(actor)).toBe("ready")
  expect(actor.getSnapshot().status).toBe("done")
})

const drive = (resume: "RESUME" | "RESUME_DEEP") => {
  const actor = createActor(readerMachine).start()

  actor.send({ type: "EDIT" })
  actor.send({ type: "NEXT" })
  expect(valueOf(actor)).toEqual({ working: { editing: "body" } })
  actor.send({ type: "PAUSE" })
  expect(valueOf(actor)).toBe("paused")
  actor.send({ type: resume })

  return valueOf(actor)
}

test("history: shallow restores the child, deep restores the whole configuration", () => {
  expect(drive("RESUME")).toEqual({ working: { editing: "title" } })
  expect(drive("RESUME_DEEP")).toEqual({ working: { editing: "body" } })
})

test("targeting the parent itself ignores history", () => {
  const actor = createActor(readerMachine).start()

  actor.send({ type: "EDIT" })
  actor.send({ type: "PAUSE" })
  actor.send({ type: "RESTART" })
  expect(valueOf(actor)).toEqual({ working: "reading" })
})

test("history is recorded when the parent exits, and a default covers the first visit", () => {
  const machine = createMachine({
    initial: "closed",
    states: {
      work: {
        initial: "one",
        states: {
          memory: { type: "history", target: "two" },
          one: {},
          two: {},
        },
      },
      closed: { on: { OPEN: "work.memory" } },
    },
  })
  const actor = createActor(machine).start()

  expect(actor.getSnapshot().history ?? {}).toEqual({})
  actor.send({ type: "OPEN" })
  expect(valueOf(actor)).toEqual({ work: "two" }) // the explicit default

  const reader = createActor(readerMachine).start()

  expect(reader.getSnapshot().history ?? {}).toEqual({})
  reader.send({ type: "PAUSE" })
  expect(Object.keys(reader.getSnapshot().history ?? {})).toHaveLength(2)
})

test("a history state without a default falls back to the parent's initial child", () => {
  const actor = createActor(
    createMachine({
      initial: "closed",
      states: {
        work: {
          initial: "one",
          states: { memory: { type: "history" }, one: {}, two: {} },
        },
        closed: { on: { OPEN: "work.memory" } },
      },
    }),
  ).start()

  actor.send({ type: "OPEN" })
  expect(valueOf(actor)).toEqual({ work: "one" })
})

test("a history state defaults to shallow", () => {
  const actor = createActor(
    createMachine({
      initial: "work",
      states: {
        work: {
          initial: "reading",
          on: { PAUSE: "paused" },
          states: {
            reading: { on: { EDIT: "editing" } },
            editing: {
              initial: "title",
              states: { title: { on: { NEXT: "body" } }, body: {} },
            },
            memory: { type: "history" },
          },
        },
        paused: { on: { RESUME: "work.memory" } },
      },
    }),
  ).start()

  actor.send({ type: "EDIT" })
  actor.send({ type: "NEXT" })
  actor.send({ type: "PAUSE" })
  actor.send({ type: "RESUME" })
  expect(valueOf(actor)).toEqual({ work: { editing: "title" } })
})

test("a timer owned by a parent keeps running while its children change", () => {
  let time = 0
  const jobs = new Map<number, { at: number; run: () => void }>()
  let next = 0
  const clock: Clock = {
    setTimeout: (run, delay) => {
      jobs.set(++next, { at: time + delay, run })

      return next
    },
    clearTimeout: (id) => {
      jobs.delete(id as number)
    },
  }
  const advance = (ms: number) => {
    const end = time + ms

    for (const [id, job] of jobs) {
      if (job.at > end) continue
      jobs.delete(id)
      time = job.at
      job.run()
    }

    time = end
  }

  const actor = createActor(
    createMachine({
      initial: "parent",
      states: {
        parent: {
          initial: "a",
          after: { 100: "expired" },
          states: { a: { on: { NEXT: "b" } }, b: {} },
        },
        expired: { type: "final" },
      },
    }),
    { clock },
  ).start()

  advance(60)
  actor.send({ type: "NEXT" })
  expect(valueOf(actor)).toEqual({ parent: "b" })
  advance(40)
  expect(valueOf(actor)).toBe("expired")
})

test("matches names the whole path from the root, and the compiler rejects paths that cannot exist", () => {
  const untyped: Pick<Snapshot, "matches"> = orderSnapshot

  expect(orderSnapshot.matches("checkout")).toBe(true)
  expect(orderSnapshot.matches("checkout.address")).toBe(true)
  expect(orderSnapshot.matches({ checkout: "address" })).toBe(true)
  expect(orderSnapshot.matches({ checkout: "payment" })).toBe(false)
  expect(untyped.matches("address")).toBe(false)
  expect(untyped.matches("checkout.adress")).toBe(false)
})
