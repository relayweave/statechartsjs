import type { Actor, Machine, Snapshot } from "./types.js"

/**
 * The actor type of a machine: what `createActor(machine)` returns. Pass an actor to
 * get it back unchanged. Use it to type props, context values and helpers that
 * receive an actor, with the machine's state paths and state value intact.
 *
 * @example
 * type ToggleActor = ActorFrom<typeof toggle>
 */
export type ActorFrom<T> =
  T extends Machine<
    infer C,
    infer E,
    infer I,
    infer O,
    infer Em,
    infer P,
    infer V
  >
    ? Actor<C, E, I, O, Em, P, V>
    : T extends Actor<
          infer C,
          infer E,
          infer I,
          infer O,
          infer Em,
          infer P,
          infer V
        >
      ? Actor<C, E, I, O, Em, P, V>
      : never

/**
 * The snapshot type of a machine or actor, discriminated by `status`. This, not
 * `Snapshot<typeof machine>`, is how you name a machine's snapshot: the first
 * type argument of `Snapshot` is the context, not the machine.
 *
 * @example
 * type ToggleSnapshot = SnapshotFrom<typeof toggle>
 */
export type SnapshotFrom<T> =
  T extends Machine<
    infer C,
    infer E,
    infer _I,
    infer O,
    infer _Em,
    infer P,
    infer V
  >
    ? Snapshot<C, V, O, E, P>
    : T extends Actor<
          infer C,
          infer E,
          infer _I,
          infer O,
          infer _Em,
          infer P,
          infer V
        >
      ? Snapshot<C, V, O, E, P>
      : never

/**
 * The context type a machine or actor was declared with. Snapshots expose it as
 * deeply readonly (`snapshot.context`).
 */
export type ContextFrom<T> =
  T extends Machine<infer C, infer _E, infer _I, infer _O, infer _Em>
    ? C
    : T extends Actor<infer C, infer _E, infer _I, infer _O, infer _Em>
      ? C
      : never

/**
 * The type of `snapshot.value` for a machine or actor: a state name, a nested
 * `{ parent: child }` object, or one entry per region of a parallel state.
 * `unknown` for a machine without a declared state tree.
 */
export type StateValueFrom<T> =
  T extends Machine<
    infer _C,
    infer _E,
    infer _I,
    infer _O,
    infer _Em,
    infer _P,
    infer V
  >
    ? V
    : T extends Actor<
          infer _C,
          infer _E,
          infer _I,
          infer _O,
          infer _Em,
          infer _P,
          infer V
        >
      ? V
      : never
