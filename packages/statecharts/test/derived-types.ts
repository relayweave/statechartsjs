import { expectTypeOf } from "vitest"
import {
  createActor,
  event,
  setup,
  waitFor,
  type ActorFrom,
  type ContextFrom,
  type EventFrom,
  type Snapshot,
  type SnapshotFrom,
  type StateValueFrom,
} from "../src/index.js"

const editor = setup<{
  context: { text: string }
  output: { saved: boolean }
}>()({
  events: { TOGGLE: event(), SAVE: event(), FINISH: event() },
}).createMachine({
  context: { text: "" },
  output: () => ({ saved: true }),
  initial: "editing",
  states: {
    editing: {
      type: "parallel",
      states: {
        bold: {
          initial: "off",
          states: {
            off: { on: { TOGGLE: "on" } },
            on: { on: { TOGGLE: "off" } },
          },
        },
        list: {},
      },
      on: { FINISH: "done" },
    },
    review: {
      initial: "reading",
      states: {
        reading: {},
        memory: { type: "history" },
        approved: { type: "final" },
      },
    },
    done: { type: "final" },
  },
})

type EditorActor = ActorFrom<typeof editor>
type EditorSnapshot = SnapshotFrom<typeof editor>

export function derivedHelpers(): void {
  const actor = createActor(editor)

  expectTypeOf(actor).toEqualTypeOf<EditorActor>()
  expectTypeOf(actor.getSnapshot()).toEqualTypeOf<EditorSnapshot>()
  expectTypeOf<ActorFrom<EditorActor>>().toEqualTypeOf<EditorActor>()
  expectTypeOf<SnapshotFrom<EditorActor>>().toEqualTypeOf<EditorSnapshot>()
  expectTypeOf<ContextFrom<typeof editor>>().toEqualTypeOf<{ text: string }>()
  expectTypeOf<ContextFrom<EditorActor>>().toEqualTypeOf<{ text: string }>()
  expectTypeOf<EventFrom<EditorActor>>().toEqualTypeOf<
    EventFrom<typeof editor>
  >()
  expectTypeOf<StateValueFrom<typeof editor>>().toEqualTypeOf<
    StateValueFrom<EditorActor>
  >()
  // The first type argument of `Snapshot` is the context, not the machine.
  expectTypeOf<Snapshot<typeof editor>["context"]>().not.toEqualTypeOf<
    EditorSnapshot["context"]
  >()
  // @ts-expect-error a machine or actor has no `SnapshotFrom` of a plain context
  expectTypeOf<SnapshotFrom<{ text: string }>>().not.toBeNever()
}

export function stateValueFollowsTheStateTree(): void {
  type Value = StateValueFrom<typeof editor>
  const value: Value = createActor(editor).getSnapshot().value

  // Parallel regions are listed by name; an atomic region is `{}`.
  if (typeof value === "string") {
    expectTypeOf(value).toEqualTypeOf<"done">()

    return
  }

  if ("editing" in value) {
    expectTypeOf(value.editing.bold).toEqualTypeOf<"off" | "on">()
    expectTypeOf(value.editing.list).toEqualTypeOf<Record<never, never>>()
    // @ts-expect-error the region does not exist
    void value.editing.italic
  }

  if ("review" in value)
    // History pseudostates are never active; final children are plain names.
    expectTypeOf(value.review).toEqualTypeOf<"reading" | "approved">()
}

export function statusNarrowsTheSnapshot(): void {
  const snapshot = createActor(editor).getSnapshot()

  if (snapshot.status === "done") {
    expectTypeOf(snapshot.output).toEqualTypeOf<{ saved: boolean }>()
  } else {
    expectTypeOf(snapshot.output).toEqualTypeOf<undefined>()
  }

  if (snapshot.status === "error") expectTypeOf(snapshot.error).toBeUnknown()

  // @ts-expect-error output is only present once the actor is done
  const output: { saved: boolean } = snapshot.output

  void output
}

export async function waitForKeepsTypeGuards(): Promise<void> {
  const actor = createActor(editor)
  const done = await waitFor(
    actor,
    (snapshot): snapshot is Extract<typeof snapshot, { status: "done" }> =>
      snapshot.status === "done",
  )

  expectTypeOf(done.output).toEqualTypeOf<{ saved: boolean }>()

  const inferred = await waitFor(
    actor,
    (snapshot) => snapshot.status === "done",
  )

  expectTypeOf(inferred.output).toEqualTypeOf<{ saved: boolean }>()

  const any = await waitFor(actor, (snapshot) => snapshot.context.text !== "")

  expectTypeOf(any).toEqualTypeOf<EditorSnapshot>()
}
