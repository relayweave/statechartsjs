import type { UnhandledActorError } from "./errors.js"
import type { ActorInput, ActorOutput } from "./service-types.js"

/**
 * Any event: an object whose `type` string names it. Events you declare add their payload
 * fields next to `type`.
 */
export type EventObject = { readonly type: string }

/**
 * The event a machine sees when its actor starts; `input` is the value passed to
 * `createActor`.
 */
export interface InitEvent {
  readonly type: "relayweave.init"
  readonly input: unknown
}
/**
 * The events an implementation that runs for any transition can receive: your events plus
 * initialization, service completion/failure, state completion and timer events.
 */
export type CausalEvent<E extends EventObject> =
  | E
  | InitEvent
  | DoneActorEvent<unknown>
  | ErrorActorEvent
  | DoneStateEvent<unknown>
  | AfterEvent
/** The members of the event union `E` whose `type` is `T`. */
// Members that cannot carry `T` are dropped here rather than intersected with it:
// `{ type: "A" } & { type: "B" }` is only reduced to `never` lazily, so every lookup
// would otherwise re-walk the whole event union.
export type EventFor<
  E extends EventObject,
  T extends E["type"],
> = E extends unknown
  ? [T & E["type"]] extends [never]
    ? never
    : E["type"] extends T
      ? E
      : E & EventTag<T & E["type"]>
  : never
/**
 * The `type` field of a declared event: `EventTag<"SAVE"> & { id: string }` is the
 * `SAVE` event with an `id` payload.
 */
// An interface rather than an inline `{ readonly type: T }`: compilers re-instantiate
// anonymous types declared in generic positions on every contextual lookup.
export interface EventTag<T extends string> {
  readonly type: T
}
/** The `type` strings of the event union `E`. */
export type EventType<E extends EventObject> = E["type"]
type Callable =
  | ((...args: never[]) => unknown)
  | (abstract new (...args: never[]) => unknown)
// Objects carrying behavior (class instances, Date, Map, handles) stay usable;
// only data-only objects, arrays and tuples become deeply readonly.
type HasCallableMember<T> = {
  [K in keyof T]-?: NonNullable<T[K]> extends Callable ? true : never
}[keyof T]
type DeepReadonly<T> = T extends Callable
  ? T
  : T extends readonly unknown[]
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T extends object
      ? [HasCallableMember<T>] extends [never]
        ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
        : T
      : T
/** Context as callbacks and snapshots see it: plain data is deeply readonly. */
export type ReadonlyContext<C> = DeepReadonly<C>
/** A context patch may reuse readonly values read from the current context. */
export type ContextUpdate<C> = Partial<ReadonlyContext<C>> | ReadonlyContext<C>
/** Object-form `assign`: per-key values or reducers, never bare functions. */
export type ContextAssignment<C, E extends EventObject> = {
  readonly [K in keyof C]?:
    | Exclude<ReadonlyContext<C[K]>, Callable>
    | ((args: ActionArgs<C, E>) => ReadonlyContext<C[K]>)
}
/**
 * What an action, guard, delay, input or output callback receives: the current `context`
 * (deeply readonly) and the `event` being handled.
 */
export type ActionArgs<C, E extends EventObject> = {
  readonly context: ReadonlyContext<C>
  readonly event: E
}
/** What a guard callback receives; same shape as `ActionArgs`. */
export type GuardArgs<C, E extends EventObject> = ActionArgs<C, E>
/**
 * A side-effecting action: runs when its transition is taken and returns nothing. To
 * change context use `assign`.
 */
export type ActionImplementation<C, E extends EventObject> = (
  args: ActionArgs<C, E>,
) => void
/** A synchronous, pure predicate that decides whether a transition is taken. */
export type GuardImplementation<C, E extends EventObject> = (
  args: GuardArgs<C, E>,
) => boolean
/** The value `assign` returns: a context update applied when the action runs. */
export interface AssignDescriptor<C, E extends EventObject> {
  readonly type: "relayweave.assign"
  readonly assignment:
    | ((args: ActionArgs<C, E>) => ContextUpdate<C>)
    | ContextAssignment<C, E>
}
/** An `assign(...)` action, usable wherever an action is accepted. */
export type AssignAction<C, E extends EventObject> = AssignDescriptor<C, E>
/** Named implementations accepted by a definition; bare definitions remain open. */
export interface ImplementationNames<
  Actions extends string = string,
  Guards extends string = string,
  Delays extends string = string,
> {
  readonly actions: Actions
  readonly guards: Guards
  readonly delays: Delays
}
/**
 * The object form of a transition: where to go (`target`), when (`guard`), what to run
 * (`actions`) and whether to re-enter the source state (`reenter`).
 */
export interface TransitionConfig<
  C,
  E extends EventObject,
  Em extends EventObject = EventObject,
  Raised extends EventObject = EventObject,
> {
  readonly target?: string | readonly string[]
  readonly guard?: GuardImplementation<C, E>
  readonly actions?:
    | ActionRef<C, E, Em, Raised>
    | readonly ActionRef<C, E, Em, Raised>[]
  readonly reenter?: boolean
}
/**
 * What an event, `always`, `after` or `onDone` handler accepts: a target name, a
 * transition object or an ordered list of alternatives.
 */
export type TransitionValue<
  C,
  E extends EventObject,
  Em extends EventObject = EventObject,
  Raised extends EventObject = EventObject,
> =
  | string
  | TransitionConfig<C, E, Em, Raised>
  | readonly (string | TransitionConfig<C, E, Em, Raised>)[]
/**
 * An action: a registered name, an inline function, or an `assign`, `raise` or `emit`
 * action.
 */
export type ActionRef<
  C,
  E extends EventObject,
  Em extends EventObject = EventObject,
  Raised extends EventObject = EventObject,
> =
  | string
  | ActionImplementation<C, E>
  | AssignAction<C, E>
  | RaiseAction<C, E, Raised>
  | EmitAction<C, E, Em>
/**
 * The value `raise` returns: sends an event to the machine itself, handled after the
 * current step.
 */
export interface RaiseAction<
  C,
  E extends EventObject,
  Raised extends EventObject = EventObject,
> {
  readonly type: "relayweave.raise"
  readonly event: Raised | ((args: ActionArgs<C, E>) => Raised)
}
/** The value `emit` returns: publishes an event to `actor.on(...)` listeners. */
export interface EmitAction<
  C,
  E extends EventObject,
  Em extends EventObject = EventObject,
> {
  readonly type: "relayweave.emit"
  readonly event: Em | ((args: ActionArgs<C, E>) => Em)
}
/**
 * What a final state may declare as `output`: any structured-cloneable data or a function
 * producing it.
 */
export type StateOutput =
  | string
  | number
  | boolean
  | bigint
  | symbol
  | null
  | Readonly<Record<string, unknown>>
  | readonly unknown[]
/**
 * The definition of one state: its children, transitions, actions, invoked services, tags
 * and metadata.
 */
export interface StateConfig<
  C,
  E extends EventObject,
  Em extends EventObject = EventObject,
  S extends ActorSource | string = ActorSource | string,
> {
  readonly id?: string
  readonly initial?: string
  readonly target?: string
  readonly type?: "atomic" | "compound" | "parallel" | "final" | "history"
  readonly history?: "shallow" | "deep"
  readonly states?: Readonly<Record<string, StateConfig<C, E, Em, S>>>
  readonly on?: {
    readonly [T in E["type"] | "*"]?:
      | TransitionValue<C, T extends E["type"] ? EventFor<E, T> : E, Em, E>
      | undefined
  }
  readonly always?: TransitionValue<C, CausalEvent<E>, Em, E>
  readonly onDone?: TransitionValue<C, DoneStateEvent<unknown>, Em, E>
  readonly entry?:
    | ActionRef<C, CausalEvent<E>, Em, E>
    | readonly ActionRef<C, CausalEvent<E>, Em, E>[]
  readonly exit?:
    | ActionRef<C, CausalEvent<E>, Em, E>
    | readonly ActionRef<C, CausalEvent<E>, Em, E>[]
  readonly invoke?:
    | InvokeConfig<C, E, Em, S>
    | readonly InvokeConfig<C, E, Em, S>[]
  readonly after?: Readonly<
    Partial<
      Record<
        string | number | `${number}`,
        TransitionValue<C, AfterEvent, Em, E>
      >
    >
  >
  readonly tags?: string | readonly string[]
  readonly meta?: Readonly<Record<string, unknown>>
  readonly output?:
    | StateOutput
    | ((args: ActionArgs<C, CausalEvent<E>>) => unknown)
}
type LiteralValue<T> = Exclude<
  T,
  ((...args: never[]) => unknown) | (abstract new (...args: never[]) => unknown)
>
type ContextFactory<C, I> = (args: { readonly input: I }) => C
type OutputFactory<C, O> = (args: {
  readonly context: ReadonlyContext<C>
  readonly event: EventObject
}) => O
type MachineInitializers<C, I, O> = {
  readonly context: NonNullable<LiteralValue<C>> | ContextFactory<C, I>
  readonly output: LiteralValue<O> | OutputFactory<C, O>
}

type MachineRootFields<C, I, O> = {
  readonly version?: string
  readonly context?: C | ContextFactory<C, I>
  readonly output?: O | OutputFactory<C, O>
}

/**
 * The definition `createMachine` accepts: a state definition plus `context`, `version` and
 * `output` at the root.
 */
export type MachineConfig<
  C,
  E extends EventObject,
  I = unknown,
  O = unknown,
  Em extends EventObject = EventObject,
  S extends ActorSource | string = ActorSource | string,
> = Omit<StateConfig<C, E, Em, S>, "output"> &
  MachineRootFields<C, I, O> &
  Partial<NoInfer<MachineInitializers<C, I, O>>> &
  // Omitted initializers produce {} context and undefined output.
  (Record<never, never> extends C
    ? unknown
    : Pick<NoInfer<MachineInitializers<C, I, O>>, "context">) &
  (undefined extends O
    ? unknown
    : Pick<NoInfer<MachineInitializers<C, I, O>>, "output">)
/**
 * The event an `onDone` transition of an invoked service receives; `output` is what the
 * service produced.
 */
export interface DoneActorEvent<O> extends EventObject {
  readonly type: `relayweave.done.actor.${string}`
  readonly output: O
  readonly actorId: string
}
/** The event an `onError` transition receives when an invoked service fails. */
export interface ErrorActorEvent<TError = unknown> extends EventObject {
  readonly type: `relayweave.error.actor.${string}`
  /** The thrown value, typed by the service when it declares its error type. */
  readonly error: TError
  readonly actorId: string
}
/** The event a compound or parallel state's `onDone` transition receives when it completes. */
export interface DoneStateEvent<O> extends EventObject {
  readonly type: `relayweave.done.state.${string}`
  readonly output?: O
}
/** The event a delayed (`after`) transition receives when its timer fires. */
export interface AfterEvent extends EventObject {
  readonly type: `relayweave.after.${string}`
}
/** A machine used as a child actor: invoke it with `invoke: { src: childMachine }`. */
export interface MachineLogic {
  readonly id: string
  readonly config: unknown
  getGraph(): GraphModel
}
/**
 * Anything `invoke.src` accepts besides a registered name: a `fromPromise`/`fromCallback`
 * service or a child machine.
 */
export type ActorSource<Em extends EventObject = EventObject> =
  | ActorLogic<unknown, never, Em>
  | MachineLogic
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
/**
 * The definition of an invoked service: its `src`, `input` and the `onDone`/`onError`
 * transitions.
 */
export type InvokeConfig<
  C,
  E extends EventObject,
  Em extends EventObject = EventObject,
  S extends ActorSource | string = ActorSource | string,
> = {
  readonly id?: string
  readonly src: S & (string | ActorSource<NoInfer<E>>)
  readonly onDone?: TransitionValue<
    C,
    DoneActorEvent<NoInfer<ActorOutput<S>>>,
    Em,
    E
  >
  readonly onError?: TransitionValue<
    C,
    ErrorActorEvent<ActorError<NoInfer<S>>>,
    Em,
    E
  >
} & (ActorSource extends S
  ? { readonly input?: unknown }
  : S extends unknown
    ? { readonly src: S } & InvocationInput<C, E, ActorInput<NoInfer<S>>>
    : never)

// Definitions erase source-specific completion parameters, not authoring checks.
// A reflected handler cannot safely be called with an arbitrary service output.
type InvocationDefinition<
  C,
  E extends EventObject,
  Em extends EventObject,
> = Omit<InvokeConfig<C, E, Em>, "onDone" | "onError"> & {
  readonly onDone?: TransitionValue<C, DoneActorEvent<never>, Em, E>
  readonly onError?: TransitionValue<C, ErrorActorEvent<never>, Em, E>
}
type StateDefinition<C, E extends EventObject, Em extends EventObject> = Omit<
  StateConfig<C, E, Em>,
  "states" | "invoke"
> & {
  readonly states?: Readonly<Record<string, StateDefinition<C, E, Em>>>
  readonly invoke?:
    | InvocationDefinition<C, E, Em>
    | readonly InvocationDefinition<C, E, Em>[]
}
type MachineDefinition<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
> = Omit<StateDefinition<C, E, Em>, "output"> & MachineRootFields<C, I, O>
type LogicArguments<I, Em extends EventObject> = [
  input: I,
  signal: AbortSignal,
  sendBack: (event: Em) => void,
  sendError?: (error: unknown) => void,
]
declare const actorError: unique symbol
/** Type-only carrier of a service's error type; absent at runtime. */
export interface ActorErrorCarrier<TError> {
  readonly [actorError]?: TError
}
/**
 * A service's behavior: `fromPromise` and `fromCallback` build these, and adapters
 * can build their own. `TError` is the type of what `onError` transitions receive;
 * it is a compile-time claim, since anything can be thrown.
 */
export type ActorLogic<
  O,
  I,
  Em extends EventObject = never,
  TError = unknown,
> =
  | ({
      readonly logicType: "promise"
      /**
       * Declares the logic read-only/idempotent: restoring a checkpoint
       * restarts it without asking `restore.restartInvocations`.
       */
      readonly restartSafe?: boolean
      readonly run: (...args: LogicArguments<I, Em>) => O | PromiseLike<O>
    } & ActorErrorCarrier<TError>)
  | (void extends O
      ? {
          readonly logicType: "callback"
          /**
           * Declares the logic read-only/idempotent: restoring a checkpoint
           * restarts it without asking `restore.restartInvocations`.
           */
          readonly restartSafe?: boolean
          readonly run: (...args: LogicArguments<I, Em>) => void | (() => void)
        } & ActorErrorCarrier<TError>
      : never)
/** The type of `event.error` in an `onError` transition of a service. */
export type ActorError<T> =
  T extends ActorErrorCarrier<infer TError> ? TError : unknown
declare const statePaths: unique symbol
declare const stateValue: unique symbol
/**
 * A compiled machine definition. Create actors from it with `createActor`; swap
 * implementations with `provide`. `P` is the union of valid state paths and `V` the
 * `snapshot.value` type; both are derived from the state tree.
 */
export interface Machine<
  C = unknown,
  E extends EventObject = EventObject,
  I = unknown,
  O = unknown,
  Em extends EventObject = EventObject,
  P extends string = string,
  V = unknown,
> {
  /** Type-only carrier of the valid state paths; absent at runtime. */
  readonly [statePaths]?: P
  /** Type-only carrier of the `snapshot.value` type; absent at runtime. */
  readonly [stateValue]?: V
  readonly id: string
  readonly config: MachineDefinition<C, E, I, O, Em>
  provide(
    implementations: Implementations<C, E, Em>,
  ): Machine<C, E, I, O, Em, P, V>
  getGraph(): GraphModel
}
/**
 * Named implementations a machine resolves its string references against: actions, guards,
 * services (`actors`) and delays.
 */
export interface Implementations<
  C,
  E extends EventObject,
  Em extends EventObject = EventObject,
> {
  readonly actions?: Readonly<
    Record<string, Exclude<ActionRef<C, CausalEvent<E>, Em, E>, string>>
  >
  readonly guards?: Readonly<
    Record<string, GuardImplementation<C, CausalEvent<E>>>
  >
  readonly actors?: Readonly<Record<string, ActorSource>>
  readonly delays?: Readonly<
    Record<string, number | ((args: ActionArgs<C, CausalEvent<E>>) => number)>
  >
}
/**
 * The type-only contract of a machine: `context`, `events`, `input`, `output` and
 * `emitted`.
 */
export interface SetupTypes<
  C,
  E extends EventObject,
  I = unknown,
  O = unknown,
  Em extends EventObject = EventObject,
> {
  context: C
  events: E
  input: I
  output: O
  emitted: Em
}
type PathHead<P extends string> = P extends `${infer Head}.${string}` ? Head : P
type PathRest<
  P extends string,
  Head extends string,
> = P extends `${Head}.${infer Rest}` ? Rest : never
type EmptyMatch = Readonly<Record<string, never>>
type ChildMatch<Rest extends string> = [Rest] extends [never]
  ? EmptyMatch
  : EmptyMatch | Rest | StateObjectMatch<Rest>
/** Object form of a state-value match, keyed by the valid state paths. */
export type StateObjectMatch<P extends string> = {
  readonly [Head in PathHead<P>]?: ChildMatch<PathRest<P, Head>>
}
/**
 * Argument of `Snapshot.matches`: a dotted state path or its object form.
 * Machines without a known state tree accept any string or record.
 */
export type StateMatch<P extends string = string> = string extends P
  ? string | Readonly<Record<string, unknown>>
  : P | StateObjectMatch<P>
/** Fields every snapshot has, whatever its `status`. */
export interface SnapshotBase<C, V, E extends EventObject, P extends string> {
  readonly context: ReadonlyContext<C>
  /**
   * The active configuration in the shape of the machine's state tree: a state name
   * for a compound state whose active child is atomic or final, `{ parent: child }`
   * for deeper nesting and `{ region: value, ... }` for parallel states.
   */
  readonly value: V
  readonly active: readonly string[]
  readonly history?: Readonly<Record<string, readonly string[]>>
  readonly tags: ReadonlySet<string>
  /** `true` when the active configuration includes the dotted state path (or object form). */
  matches(value: StateMatch<P>): boolean
  hasTag(tag: string): boolean
  /** `true` when the machine would take at least one transition for `event`. */
  can(event: E): boolean
  getMeta(): Readonly<Record<string, Readonly<Record<string, unknown>>>>
}
/**
 * An immutable view of an actor at one point in time. The `status` field narrows it:
 * `"done"` carries the machine `output`, `"error"` carries the thrown `error`.
 *
 * @typeParam C Machine context. @typeParam V Type of `value`. @typeParam O Machine output.
 * @typeParam E Event union. @typeParam P Valid state paths for `matches`.
 */
export type Snapshot<
  C = unknown,
  V = unknown,
  O = unknown,
  E extends EventObject = EventObject,
  P extends string = string,
> =
  | (SnapshotBase<C, V, E, P> & {
      readonly status: "active"
      readonly output?: undefined
      readonly error?: undefined
    })
  | (SnapshotBase<C, V, E, P> & {
      readonly status: "done"
      readonly output: O
      readonly error?: undefined
    })
  | (SnapshotBase<C, V, E, P> & {
      readonly status: "stopped"
      readonly output?: undefined
      readonly error?: undefined
    })
  | (SnapshotBase<C, V, E, P> & {
      readonly status: "error"
      readonly output?: undefined
      readonly error: unknown
    })
/**
 * The timer source of an actor. Inject a fake clock in tests to fire `after` transitions
 * deterministically.
 */
export interface Clock {
  setTimeout(callback: () => void, delay: number): unknown
  clearTimeout(id: unknown): void
  /** Monotonic milliseconds, required when checkpointing pending timers. */
  now?(): number
}
/**
 * One step reported to `ActorOptions.inspect`: events received, transitions taken,
 * services started or stopped and snapshots produced.
 */
export interface InspectionEvent {
  readonly version: 1
  readonly sequence: number
  readonly actorId: string
  readonly type: string
  readonly event?: EventObject
  readonly nodeId?: string
  readonly transitionId?: string
  readonly invocationId?: string
  readonly result?: boolean
  readonly snapshot?: SnapshotLike
  readonly detail?: unknown
}
/** The fields every snapshot shares, for code that does not depend on the machine's types. */
export type SnapshotLike = Pick<
  Snapshot<unknown, unknown, unknown, EventObject>,
  "value" | "status" | "active"
>
/** Options shared by `createActor` and `restoreActor`. */
export interface ActorRuntimeOptions {
  /** Timer source; inject a fake clock in tests. */
  readonly clock?: Clock
  readonly inspect?: (event: InspectionEvent) => void
  /** `false` = simulation actor: no actions, services or timers run. */
  readonly effects?: boolean
  /**
   * Receives failures nobody observes: the actor entered `error` and no
   * subscriber has an `error` callback. Default: `globalThis.reportError`,
   * else `console.error`.
   */
  readonly reportError?: (error: UnhandledActorError) => void
}
/**
 * Options for `createActor`. `input` is required exactly when the machine
 * declares an input type that does not accept `undefined`.
 */
export type ActorOptions<I = unknown> = (undefined extends I
  ? { readonly input?: I }
  : { readonly input: I }) &
  ActorRuntimeOptions
/** Options for `restoreActor`: a persisted snapshot and its context decoder. */
export type RestoreActorOptions<C = unknown> = {
  readonly snapshot: unknown
  readonly restore: RestoreOptions<C>
} & ActorRuntimeOptions
/** A handle returned by `subscribe` and `on`; call `unsubscribe()` to stop listening. */
export interface Subscription {
  unsubscribe(): void
}
/**
 * A running machine. `send` events, read `getSnapshot()`, `subscribe` to changes and `on`
 * to listen for emitted events. Create one with `createActor`.
 */
export interface Actor<
  C = unknown,
  E extends EventObject = EventObject,
  _I = unknown,
  O = unknown,
  Em extends EventObject = EventObject,
  P extends string = string,
  V = unknown,
> {
  start(): this
  stop(): this
  send(event: E): void
  getSnapshot(): Snapshot<C, V, O, E, P>
  getPersistedSnapshot(): PersistedSnapshot
  subscribe(
    observer:
      | ((snapshot: Snapshot<C, V, O, E, P>) => void)
      | {
          next?(snapshot: Snapshot<C, V, O, E, P>): void
          error?(error: unknown): void
          complete?(): void
        },
  ): Subscription
  on<T extends Em["type"]>(
    type: T,
    listener: (event: EventFor<Em, T>) => void,
  ): Subscription
}
/**
 * A side effect the pure `transition` functions plan (an action to run, a service to
 * start, a timer to set) without executing it.
 */
export type Effect = Readonly<{ type: string; [key: string]: unknown }>
/**
 * What `initialTransition` and `transition` return: the next snapshot and the effects a
 * running actor would execute.
 */
export type TransitionResult<
  C = unknown,
  O = unknown,
  E extends EventObject = EventObject,
  P extends string = string,
  V = unknown,
> = readonly [Snapshot<C, V, O, E, P>, readonly Effect[]]
/** One state in a `getGraph()` model. */
export interface GraphNode {
  readonly id: string
  readonly key: string
  readonly parent?: string
  readonly type: string
  readonly initial?: string
  readonly history?: string
  readonly historyTarget?: string
  readonly tags: readonly string[]
  readonly meta?: Readonly<Record<string, unknown>>
  readonly entry: readonly string[]
  readonly exit: readonly string[]
  readonly invokes: readonly { readonly id: string; readonly src: string }[]
}
/** One transition in a `getGraph()` model. */
export interface GraphEdge {
  readonly id: string
  readonly source: string
  readonly targets: readonly string[]
  readonly event: string
  readonly kind: "event" | "always" | "after" | "done" | "error"
  readonly order: number
  readonly forbidden: boolean
  readonly delay?: number | string
  readonly invocationId?: string
  readonly guard?: string
  readonly actions: readonly string[]
  readonly reenter: boolean
}
/**
 * A machine's states and transitions as plain data, for diagrams, documentation and
 * analysis.
 */
export interface GraphModel {
  readonly version: 2
  readonly id: string
  readonly nodes: readonly GraphNode[]
  readonly edges: readonly GraphEdge[]
}

/** Any JSON-serializable value. */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue }

/**
 * A running service found in a checkpoint, offered to `restore.restartInvocations` for a
 * restart decision.
 */
export interface ResumeInvocation {
  readonly path: readonly string[]
  readonly id: string
  readonly src: string
  readonly logicType: "promise" | "callback"
  readonly input?: JsonValue
}

/**
 * How `restoreActor` rebuilds a checkpoint: a context decoder and explicit consent for
 * restarting services.
 */
export interface RestoreOptions<C> {
  /** Application schema decoder; must be pure and must throw on invalid context. */
  readonly context: (value: unknown) => C
  /** Required for each invoked child machine; dispatch schemas by stable invocation path. */
  readonly childContext?: (
    value: unknown,
    child: { readonly path: readonly string[]; readonly machineId: string },
  ) => unknown
  /**
   * Explicit consent to restart an invocation that was running at checkpoint
   * time. Not consulted for logic declared `restartSafe`.
   */
  readonly restartInvocations?: (
    invocation: ResumeInvocation,
    context: ReadonlyContext<C>,
  ) => boolean
}

/** A service that was running when a checkpoint was taken. */
export interface PersistedInvocation {
  readonly id: string
  readonly ownerId: string
  readonly src: string
  readonly logicType: "promise" | "callback" | "machine"
  readonly input?: JsonValue
  readonly snapshot?: PersistedSnapshot
}

/** A delayed transition that was pending when a checkpoint was taken. */
export interface PersistedTimer {
  readonly id: string
  readonly ownerId: string
  readonly remaining: number
}

/**
 * The JSON-serializable checkpoint `getPersistedSnapshot()` returns. Treat restored data
 * as untrusted: `restoreActor` validates it.
 */
export interface PersistedSnapshot {
  readonly version: 1
  readonly machine: {
    readonly id: string
    readonly version: string
    readonly definition: string
  }
  readonly state: {
    readonly context: JsonValue
    readonly active: readonly string[]
    readonly history: Readonly<Record<string, readonly string[]>>
    readonly completed: readonly string[]
    readonly status: "active" | "done" | "stopped" | "error"
    readonly output?: JsonValue
    readonly error?: JsonValue
  }
  readonly invocations: readonly PersistedInvocation[]
  readonly timers: readonly PersistedTimer[]
}
