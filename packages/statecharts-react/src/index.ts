import { createActor, restoreActor } from "@relayweave/statecharts"
import type {
  Actor,
  ActorOptions,
  EventObject,
  Machine,
  RestoreActorOptions,
  Snapshot,
} from "@relayweave/statecharts"
import {
  useCallback,
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

// Bundlers replace this expression; the declaration avoids a Node types dependency.
declare const process: { readonly env: { readonly NODE_ENV?: string } }

/** Derives a value from an actor snapshot. Keep it pure and cheap: it runs on every new snapshot. */
export type Selector<TSnapshot, TSelection> = (
  snapshot: TSnapshot,
) => TSelection

/** Decides whether two selections are equal, so an unchanged selection does not re-render. */
export type Equality<T> = (previous: T, next: T) => boolean

type CreateInit<I> = ActorOptions<I> & {
  readonly snapshot?: never
  readonly restore?: never
}
type RestoreInit<C> = RestoreActorOptions<C> & { readonly input?: never }
type ActorInit<I, C> = CreateInit<I> | RestoreInit<C>

/**
 * What the owning hooks accept as options: `input` for a new actor, or
 * `snapshot` with `restore` to resume a checkpoint (never both), plus the
 * runtime options `clock`, `inspect`, `effects` and `reportError`. It may also
 * be a function that returns them. The function runs once, when the component
 * creates its actor, so reading and parsing a stored checkpoint there happens
 * once rather than on every render.
 */
export type OwnedActorOptions<I, C> = ActorInit<I, C> | (() => ActorInit<I, C>)

type OwnedActorArgs<I, C> = undefined extends I
  ? [options?: OwnedActorOptions<I, C>]
  : [options: OwnedActorOptions<I, C>]

function isRestore<I, C>(
  options: ActorInit<I, C> | undefined,
): options is RestoreInit<C> {
  return options !== undefined && "snapshot" in options
}

function createOwnedActor<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  P extends string,
  V,
>(
  machine: Machine<C, E, I, O, Em, P, V>,
  options: OwnedActorOptions<I, C> | undefined,
): Actor<C, E, I, O, Em, P, V> {
  const resolved = typeof options === "function" ? options() : options

  if (isRestore(resolved)) return restoreActor(machine, resolved)

  // createActor's rest parameter depends on whether `I` admits undefined; the
  // hook signature already enforced that for this call.
  return createActor(machine, ...([resolved] as never))
}

type Owned<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  P extends string,
  V,
> = {
  readonly machine: Machine<C, E, I, O, Em, P, V>
  readonly actor: Actor<C, E, I, O, Em, P, V>
  warned: boolean
}

/**
 * Creates an actor owned by this component and starts it after the component
 * commits; nothing runs during render or on the server. The actor stops when
 * the component is removed. Returns the actor without subscribing to it: read
 * state with {@link useSelector}.
 *
 * The component keeps the actor, and the first `machine` it received, for its
 * whole lifetime. `options` are read once, when the actor is created, and may
 * be a function that returns the options so that work such as parsing a stored
 * checkpoint runs once. Define the machine at module scope, or memoize it;
 * give the component a new `key` to replace the actor. In development a
 * warning reports a machine that changes identity between renders.
 */
export function useActorRef<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  P extends string = string,
  V = unknown,
>(
  machine: Machine<C, E, I, O, Em, P, V>,
  ...actorOptions: OwnedActorArgs<I, C>
): Actor<C, E, I, O, Em, P, V> {
  // useState, unlike useMemo, never discards its value, so the actor is stable.
  // The initializer only creates: no machine work runs until the effect starts it.
  const [owned] = useState((): Owned<C, E, I, O, Em, P, V> => ({
    machine,
    actor: createOwnedActor(machine, actorOptions[0]),
    warned: false,
  }))
  const { actor } = owned

  if (
    process.env.NODE_ENV !== "production" &&
    owned.machine !== machine &&
    !owned.warned
  ) {
    owned.warned = true
    console.warn(
      "@relayweave/statecharts-react: useActorRef/useMachine received a different machine than on the first render. " +
        "The component keeps its first machine and its actor for its whole lifetime. " +
        "Define the machine at module scope or memoize it with useMemo. " +
        "To replace the machine on purpose, give the component a new `key`.",
    )
  }

  const startedActor = useRef<Actor<C, E, I, O, Em, P, V> | null>(null)
  const committedActor = useRef<Actor<C, E, I, O, Em, P, V> | null>(null)

  // Insertion effects are not disconnected when React Activity hides a tree.
  // Their cleanup marks actual removal/replacement; defer stopping until after
  // commit so actor cleanup cannot run inside React's insertion phase.
  useInsertionEffect(() => {
    committedActor.current = actor

    return () => {
      if (committedActor.current === actor) committedActor.current = null
      queueMicrotask(() => {
        if (committedActor.current !== actor) actor.stop()
      })
    }
  }, [actor])

  // Passive effects reconnect when Activity reveals a tree. The identity guard
  // starts only once, so visibility changes never restart actor work.
  useEffect(() => {
    if (startedActor.current !== actor) {
      startedActor.current = actor
      actor.start()
    }
  }, [actor])

  return actor
}

/**
 * Subscribes the component to part of a borrowed actor's snapshot and returns
 * the selected value. The component re-renders only when the selection changes
 * under `compare`, which defaults to `Object.is`: select primitives, or pass an
 * equality function when the selector builds a new object. The hook never
 * starts or stops the actor; unmounting only removes this subscription.
 */
export function useSelector<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  P extends string,
  V,
  TSelection,
>(
  actor: Actor<C, E, I, O, Em, P, V>,
  selector: Selector<Snapshot<C, V, O, E, P>, TSelection>,
  compare: Equality<TSelection> = Object.is,
): TSelection {
  const getSelection = useMemo(() => {
    let snapshot: Snapshot<C, V, O, E, P> | undefined
    let selection!: TSelection
    let initialized = false

    return (): TSelection => {
      const current = actor.getSnapshot()

      if (initialized && current === snapshot) return selection
      const next = selector(current)

      if (!initialized || !compare(selection, next)) selection = next
      snapshot = current
      initialized = true

      return selection
    }
  }, [actor, selector, compare])
  const subscribe = useCallback(
    (notify: () => void) => {
      const subscription = actor.subscribe(notify)

      return () => subscription.unsubscribe()
    },
    [actor],
  )

  return useSyncExternalStore(subscribe, getSelection, getSelection)
}

/**
 * Owns an actor like {@link useActorRef} and subscribes to its whole snapshot.
 * Returns `[snapshot, send, actor]`; `send` keeps its identity for the life of
 * the actor. The component re-renders on every processed event, so use
 * {@link useSelector} with a narrow selector when only part of the state matters.
 * Machine and options follow the rules of {@link useActorRef}.
 */
export function useMachine<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  P extends string = string,
  V = unknown,
>(
  machine: Machine<C, E, I, O, Em, P, V>,
  ...actorOptions: OwnedActorArgs<I, C>
): readonly [
  Snapshot<C, V, O, E, P>,
  (event: E) => void,
  Actor<C, E, I, O, Em, P, V>,
] {
  const actor = useActorRef(machine, ...actorOptions)
  const snapshot = useSelector(actor, (value) => value)
  const send = useCallback((event: E) => actor.send(event), [actor])

  return [snapshot, send, actor] as const
}

/**
 * Rethrows an actor's failure during render, so the nearest error boundary
 * handles it. An actor that fails (an action, guard or service throws without
 * an `onError` transition) ends in `status: "error"`. Without a handler the
 * actor reports the failure to the host (`console.error`, or its `reportError`
 * option), and nothing is thrown in React. Call this in the component that owns or borrows the
 * actor; it never starts or stops the actor, and it marks the failure as
 * handled so the actor does not also report it to the host. To show the failure inline
 * instead, select it: `useSelector(actor, (s) => s.status === "error")`.
 *
 * Reset the boundary with a new `key` on the owning component, which creates a
 * new actor.
 */
export function useThrowOnError<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  P extends string,
  V,
>(actor: Actor<C, E, I, O, Em, P, V>): void {
  // An `error` callback marks the failure as handled, so the actor does not
  // also report it to the host: the error boundary is the handler. An
  // insertion effect, like actor ownership in `useActorRef`, runs before the
  // owner's passive effect starts the actor, so a failure while starting is
  // handled too, and React Activity does not disconnect it while the tree is
  // hidden and the actor keeps running.
  useInsertionEffect(() => {
    const subscription = actor.subscribe({ error: () => {} })

    return () => subscription.unsubscribe()
  }, [actor])

  const failed = useSelector(actor, (snapshot) => snapshot.status === "error")

  // An error status is terminal, so the stored failure no longer changes.
  if (failed) throw actor.getSnapshot().error
}
