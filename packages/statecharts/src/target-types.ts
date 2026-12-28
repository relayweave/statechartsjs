type Key<Tree> = `${keyof Tree & (string | number)}`
type Paths<Tree> =
  string extends Key<Tree>
    ? string
    : {
        [K in keyof Tree & (string | number)]: K extends ""
          ? never
          : `${K}` | `${K}.${Paths<Tree[K]>}`
      }[keyof Tree & (string | number)]
// Built through an indexed mapped type so compiler messages list the valid
// targets instead of naming this alias.
type Flatten<Names extends string> = Names & string
type Targets<Tree, Parent> = Flatten<
  `#${string}` | Exclude<Paths<Parent>, `#${string}`> | `.${Paths<Tree>}`
>

type Field<Base, K extends PropertyKey> = K extends keyof Base
  ? NonNullable<Base[K]>
  : never
type ChildBase<Base> =
  Field<Base, "states"> extends Readonly<Record<string, infer Child>>
    ? Child
    : never

/**
 * Replaces every state-target slot of an authored transition type with the
 * targets valid at this position. The result is one transition type that keeps
 * the original guard and action typing, so no union of per-target members is
 * ever intersected with another union.
 */
type Retarget<V, Target extends string> = V extends string
  ? Target
  : V extends readonly (infer Item)[]
    ? readonly Retarget<Item, Target>[]
    : V extends object
      ? {
          readonly [K in keyof V]: K extends "target"
            ? Target | readonly Target[] | undefined
            : V[K]
        } & {
          // Keep shorthand strings and alternative arrays out of the record branch.
          readonly [Symbol.iterator]?: never
        }
      : V
type TransitionObject<Target extends string> = {
  readonly target?: Target | readonly Target[]
  readonly guard?: unknown
  readonly actions?: unknown
  readonly reenter?: unknown
  // Keep shorthand strings and alternative arrays out of the record branch.
  readonly [Symbol.iterator]?: never
}
type Transition<Target extends string> =
  | Target
  | TransitionObject<Target>
  | readonly (Target | TransitionObject<Target>)[]
type Invocation<Target extends string> = {
  readonly id?: unknown
  readonly src?: unknown
  readonly input?: unknown
  readonly onDone?: Transition<Target>
  readonly onError?: Transition<Target>
  readonly [Symbol.iterator]?: never
}
type Handlers<Base, Target extends string> = {
  readonly [K in keyof Base]?:
    | Retarget<NonNullable<Base[K]>, Target>
    | undefined
}
// Fields whose targets are rewritten by `Retarget`; `Omit` removes them from the
// authored base so the base's own `string` targets never intersect the scoped ones.
type Retargeted = "on" | "after" | "always" | "onDone"
type Nodes<Base, Tree> = {
  readonly [K in keyof Tree]: Omit<Base, Retargeted> &
    Scope<Base, Tree[K], Tree>
}
type Scope<Base, Tree, Parent> = {
  readonly states?: Nodes<ChildBase<Base>, Tree>
} & NoInfer<
  (string extends Targets<Tree, Parent>
    ? unknown
    : {
        readonly initial?: Key<Tree>
        readonly target?: Targets<Tree, Parent>
        readonly invoke?:
          | Invocation<Targets<Tree, Parent>>
          | readonly Invocation<Targets<Tree, Parent>>[]
      }) & {
    readonly on?: Handlers<Field<Base, "on">, Targets<Tree, Parent>>
    readonly after?: Handlers<Field<Base, "after">, Targets<Tree, Parent>>
    readonly always?: Retarget<Field<Base, "always">, Targets<Tree, Parent>>
    readonly onDone?: Retarget<Field<Base, "onDone">, Targets<Tree, Parent>>
  }
>

/** Structural constraint used to read state kinds off the authored config. */
export type StateShape = {
  readonly [field: string]: unknown
  readonly type?: "atomic" | "compound" | "parallel" | "final" | "history"
  readonly states?: Readonly<Record<string, StateShape>>
}
// Indexed access rather than `extends { states: infer S }`: older compilers fail
// to match inferred shapes below the root against object patterns.
type ChildStates<Shape> = "states" extends keyof Shape ? Shape["states"] : never
type IsHistory<Shape> = "type" extends keyof Shape
  ? [Shape["type"]] extends ["history"]
    ? true
    : false
  : false
type Paths2<Shape> = [ChildStates<Shape>] extends [never]
  ? never
  : string extends keyof ChildStates<Shape>
    ? string
    : {
        [K in keyof ChildStates<Shape> & string]: IsHistory<
          ChildStates<Shape>[K]
        > extends true
          ? never
          : K | `${K}.${Paths2<ChildStates<Shape>[K]>}`
      }[keyof ChildStates<Shape> & string]
/**
 * Carries the `type` and `states` of an authored definition through inference so state
 * paths and values can be derived.
 */
export type StateProbe<Shape> = {
  readonly [K in keyof Shape]: K extends "type"
    ? Shape[K]
    : K extends "states"
      ? ProbeStates<Shape[K]>
      : unknown
}
type ProbeStates<States> = {
  readonly [Name in keyof States]: StateProbe<States[Name]>
}
/**
 * Dotted paths of every state that can be active: history pseudostates are
 * excluded. Any string when the state tree is unknown.
 */
export type StatePaths<Shape> = [Paths2<Shape>] extends [never]
  ? string
  : Paths2<Shape>

/**
 * A machine definition constrained so every state target and `initial` names a state that
 * exists in its scope.
 */
// Only state keys participate in inference; reducer/service callbacks keep their
// original contextual contracts. Absolute IDs remain a runtime resolution check.
// The scoped part is a conditional distributive over the inferred `Tree` on purpose:
// while `Tree` is still being inferred, the compiler reads contextual types from the
// conditional's constraint (`Tree` replaced by `object`), and that branch is the plain
// base definition, shared by every state. Without it each state and event got its own
// generic transition type, so checking grew with states × events, and a scoped constraint
// branch lost the inferred service type of inline invocations on some compilers. The
// final check sees the resolved `Tree` and reports bad targets.
export type CheckedMachine<Base, Tree extends object> = Omit<Base, Retargeted> &
  (Tree extends unknown
    ? object extends Tree
      ? Pick<Base, Retargeted & keyof Base>
      : Scope<Base, Tree, Tree>
    : never)

// Mirrors how the runtime builds `snapshot.value`: a compound state with an atomic
// or final active child is that child's name, deeper nesting is `{ child: value }`,
// a parallel state lists every region, and a state without children is `{}`.
type StateKind<Shape> = "type" extends keyof Shape
  ? Shape["type"]
  : [keyof ChildMap<Shape>] extends [never]
    ? "atomic"
    : "compound"
type ChildMap<Shape> = "states" extends keyof Shape
  ? NonNullable<Shape["states"]>
  : {}
type ActiveChildren<States> = {
  [K in keyof States & string]: IsHistory<States[K]> extends true ? never : K
}[keyof States & string]
type CompoundValue<States> = {
  [K in ActiveChildren<States>]: StateKind<States[K]> extends "atomic" | "final"
    ? K
    : { readonly [Name in K]: StateValueOf<States[K]> }
}[ActiveChildren<States>]
/**
 * The `snapshot.value` type of a machine, derived from its state tree. `unknown`
 * when the tree is not known.
 */
export type StateValueOf<Shape> = string extends keyof ChildMap<Shape>
  ? unknown
  : StateKind<Shape> extends "parallel"
    ? {
        readonly [K in ActiveChildren<ChildMap<Shape>>]: StateValueOf<
          ChildMap<Shape>[K]
        >
      }
    : StateKind<Shape> extends "compound"
      ? CompoundValue<ChildMap<Shape>>
      : Readonly<Record<never, never>>
