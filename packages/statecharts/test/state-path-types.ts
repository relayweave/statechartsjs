import { expectTypeOf } from "vitest"
import type { Actor, StateObjectMatch } from "../src/index.js"
import {
  createActor,
  createMachine,
  setup,
  transition,
  initialTransition,
} from "../src/index.js"

const author = setup<{
  events: { type: "TOGGLE" } | { type: "DIM" } | { type: "SYNC" }
}>()({})
const lamp = author.createMachine({
  initial: "off",
  states: {
    off: { on: { TOGGLE: "on" } },
    on: {
      initial: "bright",
      states: {
        bright: { on: { DIM: "dimmed" } },
        dimmed: {},
      },
    },
    sync: {
      type: "parallel",
      states: {
        left: { initial: "idle", states: { idle: {}, busy: {} } },
        right: {},
      },
    },
  },
})

export function matchesAcceptOnlyDeclaredStatePaths(): void {
  const snapshot = createActor(lamp).getSnapshot()

  expectTypeOf(snapshot.matches)
    .parameter(0)
    .toEqualTypeOf<
      | "off"
      | "on"
      | "on.bright"
      | "on.dimmed"
      | "sync"
      | "sync.left"
      | "sync.left.idle"
      | "sync.left.busy"
      | "sync.right"
      | StateObjectMatch<
          | "off"
          | "on"
          | "on.bright"
          | "on.dimmed"
          | "sync"
          | "sync.left"
          | "sync.left.idle"
          | "sync.left.busy"
          | "sync.right"
        >
    >()
  snapshot.matches("off")
  snapshot.matches("on.dimmed")
  snapshot.matches("sync.left.busy")
  // @ts-expect-error a misspelled nested state can never match
  snapshot.matches("on.dim")
  // @ts-expect-error an event name is not a state path
  snapshot.matches("DIM")
  // @ts-expect-error a child key is not a top-level state
  snapshot.matches("dimmed")
  // @ts-expect-error a partial path does not name a state
  snapshot.matches("on.")
  // @ts-expect-error unknown root states are rejected
  snapshot.matches("missing")
}

export function matchesAcceptTheObjectForm(): void {
  const snapshot = createActor(lamp).getSnapshot()

  snapshot.matches({ on: "bright" })
  snapshot.matches({ on: { dimmed: {} } })
  snapshot.matches({ sync: { left: "busy", right: {} } })
  snapshot.matches({ off: {} })
  // @ts-expect-error unknown child of a known state
  snapshot.matches({ on: "dim" })
  // @ts-expect-error unknown root key
  snapshot.matches({ missing: {} })
  // @ts-expect-error a sibling's child is not a child of this state
  snapshot.matches({ off: "bright" })
  // @ts-expect-error nested typo in a parallel region
  snapshot.matches({ sync: { left: "idel" } })
}

export function typedPathsSurviveSubscriptionsAndPureTransitions(): void {
  const actor = createActor(lamp)

  actor.subscribe((snapshot) => {
    snapshot.matches("on.bright")
    // @ts-expect-error the observer snapshot is typed too
    snapshot.matches("on.dim")
  })
  actor.subscribe({
    next(snapshot) {
      snapshot.matches("sync.left.idle")
      // @ts-expect-error the observer snapshot is typed too
      snapshot.matches("sync.idle")
    },
  })

  const [initial] = initialTransition(lamp)
  const [next] = transition(lamp, initial, { type: "TOGGLE" })

  next.matches("on")
  // @ts-expect-error pure transition results carry the same paths
  next.matches("lit")
}

export function providedMachinesKeepTheirPaths(): void {
  const provided = lamp.provide({})

  createActor(provided).getSnapshot().matches("on.bright")
  // @ts-expect-error provide() keeps the declared state tree
  createActor(provided).getSnapshot().matches("on.bright.deep")
}

export function untypedMachinesFallBackToStrings(): void {
  const plain = createMachine({ initial: "a", states: { a: {} } })
  const snapshot = createActor(plain).getSnapshot()

  snapshot.matches("anything.goes")
  snapshot.matches({ anything: "goes" })
  expectTypeOf(snapshot.matches)
    .parameter(0)
    .toEqualTypeOf<string | Readonly<Record<string, unknown>>>()

  const flat = author.createMachine({ id: "flat" })

  createActor(flat).getSnapshot().matches("anything")
}

export function typedActorsStayAssignableToUnpathedAnnotations(): void {
  const widened: Actor<
    Record<string, never>,
    { type: "TOGGLE" } | { type: "DIM" } | { type: "SYNC" }
  > = createActor(lamp)

  widened.getSnapshot().matches("anything")
}

export function historyPseudostatesAreNotStatePaths(): void {
  const machine = author.createMachine({
    initial: "working",
    states: {
      working: {
        initial: "reading",
        states: {
          reading: { on: { TOGGLE: "editing" } },
          editing: {},
          recent: { type: "history", history: "shallow" },
        },
      },
      paused: { on: { TOGGLE: "working.recent" } },
      memory: { type: "history" },
    },
  })
  const snapshot = createActor(machine).getSnapshot()

  snapshot.matches("working.reading")
  snapshot.matches({ working: "editing" })
  // @ts-expect-error a history pseudostate is never active
  snapshot.matches("working.recent")
  // @ts-expect-error history pseudostates are excluded at the root too
  snapshot.matches("memory")
  // @ts-expect-error nor can the object form name one
  snapshot.matches({ working: "recent" })
  expectTypeOf(snapshot.matches).parameter(0).not.toEqualTypeOf<string>()
}
