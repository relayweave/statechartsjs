import type {
  ActionArgs,
  ActorError,
  ActionRef,
  CausalEvent,
  ActorSource,
  AfterEvent,
  DoneActorEvent,
  DoneStateEvent,
  ErrorActorEvent,
  EventFor,
  EventObject,
  GuardImplementation,
  ImplementationNames,
  Implementations,
  Machine,
  MachineConfig,
  ReadonlyContext,
  StateConfig,
  TransitionConfig,
  TransitionValue,
} from "./types.js"
import type {
  CheckedEventMap,
  EventMap,
  EventMapTypes,
  SetupEvents,
} from "./events.js"
import type {
  CheckedMachine,
  StatePaths,
  StateValueOf,
  StateProbe,
  StateShape,
} from "./target-types.js"
import type {
  ActorInput,
  ActorOutput,
  SourceEmissions,
} from "./service-types.js"

/** The services a `setup({ actors })` call registers, by name. */
export type ActorImplementations = Readonly<Record<string, ActorSource>>

type InvocationInput<C, E extends EventObject, I> = [I] extends [never]
  ? { readonly input?: undefined }
  : undefined extends I
    ? {
        readonly input?:
          | I
          | ((args: ActionArgs<C, CausalEvent<E>>) => ReadonlyContext<I>)
      }
    : {
        readonly input:
          | I
          | ((args: ActionArgs<C, CausalEvent<E>>) => ReadonlyContext<I>)
      }
type RegisteredActionRef<
  C,
  E extends EventObject,
  Em extends EventObject,
  Raised extends EventObject,
  Names extends ImplementationNames,
> = string extends Names["actions"]
  ? ActionRef<C, E, Em, Raised>
  : Names["actions"] | Exclude<ActionRef<C, E, Em, Raised>, string>
type RegisteredTransitionConfig<
  C,
  E extends EventObject,
  Em extends EventObject,
  Raised extends EventObject,
  Names extends ImplementationNames,
> = Omit<TransitionConfig<C, E, Em, Raised>, "guard" | "actions"> & {
  readonly guard?: Names["guards"] | GuardImplementation<C, E>
  readonly actions?:
    | RegisteredActionRef<C, E, Em, Raised, Names>
    | readonly RegisteredActionRef<C, E, Em, Raised, Names>[]
}
type RegisteredTransitionValue<
  C,
  E extends EventObject,
  Em extends EventObject,
  Raised extends EventObject,
  Names extends ImplementationNames,
> = string extends Names["actions"]
  ? string extends Names["guards"]
    ? TransitionValue<C, E, Em, Raised>
    : | string
      | RegisteredTransitionConfig<C, E, Em, Raised, Names>
      | readonly (
          | string
          | RegisteredTransitionConfig<C, E, Em, Raised, Names>
        )[]
  : | string
    | RegisteredTransitionConfig<C, E, Em, Raised, Names>
    | readonly (string | RegisteredTransitionConfig<C, E, Em, Raised, Names>)[]
// The invocation of a service that sends back events the machine does not accept:
// the name of the required property tells the author what to fix.
type SendBackProblem<
  Name extends string,
  Sent extends string,
  Declared extends string,
> = [Exclude<Sent, Declared>] extends [never]
  ? `Service '${Name}' sends back '${Sent}' with a payload the declared '${Sent}' event does not allow`
  : `Declare '${Exclude<Sent, Declared>}' in setup({ events }): service '${Name}' sends it back`
type UndeclaredEvents<
  Name extends string,
  Sent extends string,
  Declared extends string,
> = {
  readonly src: Name
} & {
  readonly [Problem in SendBackProblem<Name, Sent, Declared>]: never
}
type NamedInvocation<
  C,
  E extends EventObject,
  Em extends EventObject,
  A extends ActorImplementations,
  Names extends ImplementationNames,
> = {
  [K in keyof A & string]: [SourceEmissions<A[K]>] extends [E]
    ? {
        readonly id?: string
        readonly src: K
        readonly onDone?: RegisteredTransitionValue<
          C,
          DoneActorEvent<ActorOutput<A[K]>>,
          Em,
          E,
          Names
        >
        readonly onError?: RegisteredTransitionValue<
          C,
          ErrorActorEvent<ActorError<A[K]>>,
          Em,
          E,
          Names
        >
      } & InvocationInput<C, E, ActorInput<A[K]>>
    : UndeclaredEvents<K, SourceEmissions<A[K]>["type"], E["type"]>
}[keyof A & string]
type InlineInvocation<
  C,
  E extends EventObject,
  Em extends EventObject,
  S extends ActorSource | string,
  Names extends ImplementationNames,
> = S extends ActorSource
  ? {
      readonly id?: string
      readonly src: S & ActorSource<NoInfer<E>>
      readonly onDone?: RegisteredTransitionValue<
        C,
        DoneActorEvent<NoInfer<ActorOutput<S>>>,
        Em,
        E,
        Names
      >
      readonly onError?: RegisteredTransitionValue<
        C,
        ErrorActorEvent<NoInfer<ActorError<S>>>,
        Em,
        E,
        Names
      >
    } & InvocationInput<C, E, ActorInput<NoInfer<S>>>
  : never
type RegisteredInvocation<
  C,
  E extends EventObject,
  Em extends EventObject,
  A extends ActorImplementations,
  S extends ActorSource | string,
  Names extends ImplementationNames,
> = NamedInvocation<C, E, Em, A, Names> | InlineInvocation<C, E, Em, S, Names>

/**
 * A state definition checked against the names registered by `setup`: actions, guards,
 * delays and services.
 */
export type RegisteredStateConfig<
  C,
  E extends EventObject,
  Em extends EventObject,
  A extends ActorImplementations,
  S extends ActorSource | string = ActorSource | string,
  Names extends ImplementationNames = ImplementationNames,
> = Omit<
  StateConfig<C, E, Em, S>,
  "states" | "invoke" | "on" | "always" | "onDone" | "entry" | "exit" | "after"
> & {
  readonly states?: Readonly<
    Record<string, RegisteredStateConfig<C, E, Em, A, S, Names>>
  >
  readonly on?: {
    readonly [T in E["type"] | "*"]?:
      | RegisteredTransitionValue<
          C,
          T extends E["type"] ? EventFor<E, T> : E,
          Em,
          E,
          Names
        >
      | undefined
  }
  readonly always?: RegisteredTransitionValue<C, CausalEvent<E>, Em, E, Names>
  readonly onDone?: RegisteredTransitionValue<
    C,
    DoneStateEvent<unknown>,
    Em,
    E,
    Names
  >
  readonly entry?:
    | RegisteredActionRef<C, CausalEvent<E>, Em, E, Names>
    | readonly RegisteredActionRef<C, CausalEvent<E>, Em, E, Names>[]
  readonly exit?:
    | RegisteredActionRef<C, CausalEvent<E>, Em, E, Names>
    | readonly RegisteredActionRef<C, CausalEvent<E>, Em, E, Names>[]
  readonly invoke?:
    | RegisteredInvocation<C, E, Em, A, S, Names>
    | readonly RegisteredInvocation<C, E, Em, A, S, Names>[]
  readonly after?: Readonly<
    Partial<
      Record<
        Names["delays"] | number | `${number}`,
        RegisteredTransitionValue<C, AfterEvent, Em, E, Names>
      >
    >
  >
}
// Keep an unregistered setup on the base config; the recursive registry type
// loses contextual context typing for inline invocation completion actions.
type OpenImplementationNames<Names extends ImplementationNames> =
  string extends Names["actions"]
    ? string extends Names["guards"]
      ? string extends Names["delays"]
        ? true
        : false
      : false
    : false
/** The definition `setup(...).createMachine` accepts for the registered contract. */
export type RegisteredMachineConfig<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  A extends ActorImplementations,
  S extends ActorSource | string = ActorSource | string,
  Names extends ImplementationNames = ImplementationNames,
> = [keyof A] extends [never]
  ? OpenImplementationNames<Names> extends true
    ? MachineConfig<C, E, I, O, Em, S>
    : Omit<RegisteredStateConfig<C, E, Em, A, S, Names>, "output"> &
        Pick<MachineConfig<C, E, I, O, Em, S>, "context" | "output" | "version">
  : Omit<RegisteredStateConfig<C, E, Em, A, S, Names>, "output"> &
      Pick<MachineConfig<C, E, I, O, Em, S>, "context" | "output" | "version">
/**
 * A machine created by `setup(...).createMachine`. Its `provide` accepts replacements only
 * for registered names, with the registered types.
 */
export type RegisteredMachine<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  A extends ActorImplementations,
  Names extends ImplementationNames = ImplementationNames,
  P extends string = string,
  V = unknown,
> = Omit<Machine<C, E, I, O, Em, P, V>, "provide"> & {
  provide<
    Actions extends Readonly<Record<string, unknown>> = {},
    Guards extends Readonly<Record<string, unknown>> = {},
    Delays extends Readonly<Record<string, unknown>> = {},
    Actors extends Readonly<Record<string, unknown>> = {},
  >(implementations: {
    readonly actions?: NamedRegistry<
      Actions,
      Names["actions"],
      NonNullable<Implementations<C, E, Em>["actions"]>[string],
      "action"
    >
    readonly guards?: NamedRegistry<
      Guards,
      Names["guards"],
      NonNullable<Implementations<C, E, Em>["guards"]>[string],
      "guard"
    >
    readonly delays?: NamedRegistry<
      Delays,
      Names["delays"],
      NonNullable<Implementations<C, E, Em>["delays"]>[string],
      "delay"
    >
    readonly actors?: NamedRegistry<
      Actors,
      keyof A & string,
      ActorSource,
      "service"
    > &
      Partial<A>
  }): RegisteredMachine<C, E, I, O, Em, A, Names, P, V>
}
type NamedRegistry<
  Values extends Readonly<Record<string, unknown>>,
  Names extends string,
  Value,
  Kind extends string,
> = { readonly [K in keyof Values]: Value } & {
  readonly [K in Exclude<keyof Values, Names>]: UnknownName<
    Kind,
    K & string,
    Names
  >
}
/** What the compiler reports for a replacement whose name was never registered. */
export interface UnknownName<
  Kind extends string,
  Name extends string,
  Registered,
> {
  readonly error: `Unknown ${Kind} '${Name}'`
  readonly registered: Registered
}

/** Reverse-mapped registries retain literal names and contextual callback types. */
export interface SetupImplementations<
  C,
  E extends EventObject,
  Em extends EventObject,
  Actions extends Readonly<Record<string, unknown>>,
  Guards extends Readonly<Record<string, unknown>>,
  Delays extends Readonly<Record<string, unknown>>,
> {
  readonly actions?: {
    readonly [K in keyof Actions]: NonNullable<
      Implementations<C, E, Em>["actions"]
    >[string]
  }
  readonly guards?: {
    readonly [K in keyof Guards]: NonNullable<
      Implementations<C, E, Em>["guards"]
    >[string]
  }
  readonly delays?: {
    readonly [K in keyof Delays]: NonNullable<
      Implementations<C, E, Em>["delays"]
    >[string]
  }
}
/**
 * The optional type-only contract of `setup<Contract>()`: `context`, `events`, `input`,
 * `output` and `emitted`.
 */
export interface SetupTypes<
  C = unknown,
  E extends EventObject = EventObject,
  I = unknown,
  O = unknown,
  Em extends EventObject = EventObject,
> {
  readonly context?: C
  readonly events?: E
  readonly input?: I
  readonly output?: O
  readonly emitted?: Em
}
/**
 * What `setup({ ... })` accepts: the type-only `types` contract, an `events` map, `actors`
 * and named `actions`, `guards` and `delays`.
 */
export type SetupOptions<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  A extends ActorImplementations,
  Actions extends Readonly<Record<string, unknown>>,
  Guards extends Readonly<Record<string, unknown>>,
  Delays extends Readonly<Record<string, unknown>>,
  M extends EventMap,
> = {
  readonly types?: SetupTypes<C, E, I, O, Em>
  readonly events?: CheckedEventMap<M>
  readonly actors?: A
} & SetupImplementations<
  NoInfer<C>,
  NoInfer<SetupEvents<E, M>>,
  NoInfer<Em>,
  Actions,
  Guards,
  Delays
> &
  EventMapTypes<M>

type DeclaredType<T, K extends keyof SetupTypes, Default> = K extends keyof T
  ? T[K]
  : Default
/**
 * The function `setup<Contract>()` returns: call it with the runtime options (`events`,
 * `actors`, `actions`, `guards`, `delays`) to get a `SetupResult`.
 */
export type TypeFirstSetup<T extends SetupTypes> = SetupFactory<
  DeclaredType<T, "context", Record<string, never>>,
  Extract<DeclaredType<T, "events", EventObject>, EventObject>,
  DeclaredType<T, "input", unknown>,
  DeclaredType<T, "output", unknown>,
  Extract<DeclaredType<T, "emitted", EventObject>, EventObject>,
  "events" extends keyof T ? true : false
>
/** The call signature `setup<Contract>()` returns: pass it the runtime options to get a `SetupResult`. */
export interface SetupFactory<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  HasEvents extends boolean,
> {
  <
    A extends ActorImplementations = {},
    Actions extends Readonly<Record<string, unknown>> = {},
    Guards extends Readonly<Record<string, unknown>> = {},
    Delays extends Readonly<Record<string, unknown>> = {},
    M extends EventMap = {},
  >(
    options: SetupOptions<C, E, I, O, Em, A, Actions, Guards, Delays, M> & {
      readonly types?: never
    } & (HasEvents extends true ? { readonly events?: never } : unknown),
  ): SetupResult<
    C,
    SetupEvents<E, M>,
    I,
    O,
    Em,
    A,
    ImplementationNames<
      RegisteredKeys<Actions>,
      RegisteredKeys<Guards>,
      RegisteredKeys<Delays>
    >
  >
}

/** The names registered in an implementation map, or `string` when none are registered. */
export type RegisteredKeys<Values extends Readonly<Record<string, unknown>>> = [
  keyof Values,
] extends [never]
  ? string
  : keyof Values & string
type ExtendedKeys<
  Current extends string,
  Added extends string,
> = string extends Current
  ? [Added] extends [never]
    ? string
    : Added
  : Current | Added

/**
 * What `setup(...)` returns: `createMachine` builds a machine whose names, events and
 * state paths are checked; `extend` registers more implementations on a copy.
 */
export interface SetupResult<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  A extends ActorImplementations,
  Names extends ImplementationNames = ImplementationNames<never, never, never>,
> {
  createMachine<
    S extends ActorSource | string = never,
    const Tree extends object = Record<string, unknown>,
    const Shape extends StateShape = StateShape,
  >(
    config: CheckedMachine<
      RegisteredMachineConfig<C, E, I, O, Em, A, S, Names>,
      Tree
    > &
      StateProbe<Shape>,
  ): RegisteredMachine<
    C,
    E,
    I,
    O,
    Em,
    A,
    Names,
    StatePaths<Shape>,
    StateValueOf<Shape>
  >
  extend<
    Actions extends Readonly<Record<string, unknown>> = {},
    Guards extends Readonly<Record<string, unknown>> = {},
    Delays extends Readonly<Record<string, unknown>> = {},
  >(
    implementations: SetupImplementations<C, E, Em, Actions, Guards, Delays>,
  ): SetupResult<
    C,
    E,
    I,
    O,
    Em,
    A,
    ImplementationNames<
      ExtendedKeys<Names["actions"], keyof Actions & string>,
      ExtendedKeys<Names["guards"], keyof Guards & string>,
      ExtendedKeys<Names["delays"], keyof Delays & string>
    >
  >
}
