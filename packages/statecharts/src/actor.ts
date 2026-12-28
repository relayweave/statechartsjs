import {
  assertImplemented,
  changesResources,
  getModel,
  initialPlan,
  makeSnapshot,
  nextPlan,
  sameState,
} from "./engine.js"
import type {
  CompiledInvocation,
  CompiledNode,
  CompiledAfter,
  ExecutionEffect,
  RuntimeState,
} from "./engine.js"
import type {
  ActionArgs,
  Actor,
  ActorLogic,
  ActorOptions,
  ActorRuntimeOptions,
  ActorSource,
  DoneActorEvent,
  ErrorActorEvent,
  EventFor,
  EventObject,
  Machine,
  Snapshot,
  Subscription,
} from "./types.js"
import { assertSynchronous, isEvent } from "./validation.js"
import {
  invocationSource,
  machineIdentity,
  persistState,
} from "./persistence.js"
import type { PreparedInvocation, PreparedResume } from "./persistence.js"
import { jsonValue } from "./json.js"
import type {
  PersistedInvocation,
  PersistedSnapshot,
  PersistedTimer,
} from "./types.js"
import { defaultClock } from "./clock.js"
import { explainFrozenContext } from "./freeze.js"
import { UnhandledActorError } from "./errors.js"

type Observer<C, E extends EventObject, O> = {
  readonly next?: (snapshot: Snapshot<C, unknown, O, E>) => void
  readonly error?: (error: unknown) => void
  readonly complete?: () => void
}
type TraceFields = {
  readonly nodeId?: string
  readonly transitionId?: string
  readonly invocationId?: string
  readonly result?: boolean
}
type ServiceScope = {
  readonly invocationId: string
  readonly path: string
  readonly ownerId: string
  readonly generation: object
  readonly controller: AbortController
  disposed: boolean
  disposer?: () => void
  input?: unknown
  child?: Actor<unknown, EventObject, unknown, unknown, EventObject>
}
type TimerScope = {
  readonly id: string
  readonly ownerId: string
  readonly token: number
  readonly generation: object
  handle?: unknown
  cancelled: boolean
  readonly delay: number
  readonly startedAt?: number
}

let nextActorId = 0

type ActorInternals = {
  readonly whenQuiescent: (callback: () => void) => void
  readonly version: string | undefined
}

const internalsRegistry = new WeakMap<object, ActorInternals>()

/**
 * Internals `persistCheckpoints` needs: a scheduler that runs a callback once the actor is
 * quiescent (outside a macrostep, with an empty mailbox and no effect or cleanup in progress;
 * immediately when it already is, callbacks must not throw) and the machine version.
 */
export function actorInternals(actor: object): ActorInternals {
  const internals = internalsRegistry.get(actor)

  if (!internals)
    throw new TypeError("actor: expected an actor created by createActor")

  return internals
}

function reportToHost(error: UnhandledActorError): void {
  if (typeof globalThis.reportError === "function")
    globalThis.reportError(error)
  else console.error(error)
}

/** Notification consumers cannot interrupt execution; their failures stay host-visible. */
function deliver<T>(
  listener: ((value: T) => void) | undefined,
  value: T,
): void {
  try {
    listener?.(value)
  } catch (error) {
    queueMicrotask(() => {
      throw error
    })
  }
}

const invocationEventExists = (node: CompiledNode, type: string): boolean =>
  (node.transitions.get(type)?.length ?? 0) > 0
const isMachine = (
  source: unknown,
): source is Machine<unknown, EventObject, unknown, unknown, EventObject> =>
  typeof source === "object" &&
  source !== null &&
  "getGraph" in source &&
  typeof source.getGraph === "function" &&
  "config" in source

const invocationInput = (
  invocation: CompiledInvocation,
  context: unknown,
  event: EventObject,
): unknown =>
  typeof invocation.input === "function"
    ? invocation.input({ context, event } as ActionArgs<unknown, EventObject>)
    : invocation.input

/** Options accepted by the shared actor constructor, with or without a restored checkpoint. */
type InstanceOptions<I> = ActorRuntimeOptions & { readonly input?: I }

/**
 * Creates an actor for a machine. The actor is idle until `start()` is called; events sent
 * before that are queued. Nothing runs at creation except planning the initial snapshot.
 *
 * Throws when the machine references a guard, action, actor or delay that has no
 * implementation, listing every missing name. Pass `input` when the machine declares an input
 * type. To resume a checkpoint use `restoreActor` instead.
 *
 * An actor that fails (a throwing action, a service error without `onError`, ...) moves to
 * `status: "error"`. Failures nobody observes are reported through `options.reportError`
 * (default: `globalThis.reportError`, else `console.error`); subscribing with an `error`
 * callback handles them instead.
 */
export function createActor<
  C,
  E extends EventObject,
  I = unknown,
  O = unknown,
  Em extends EventObject = EventObject,
  P extends string = string,
  V = unknown,
>(
  machine: Machine<C, E, I, O, Em, P, V>,
  ...actorOptions: undefined extends I
    ? [options?: ActorOptions<I>]
    : [options: ActorOptions<I>]
): Actor<C, E, I, O, Em, P, V> {
  return instantiate(machine, actorOptions[0] ?? {}) as Actor<
    C,
    E,
    I,
    O,
    Em,
    P,
    V
  >
}

/** Internal execution boundary used only by the opt-in verification subpath. */
export interface ActorControl {
  beforeStep(): void
  source(
    source: ActorSource,
    invocationId: string,
    nodeId: string,
    input: unknown,
  ): ActorSource
}

export function createControlledActor<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
>(
  machine: Machine<C, E, I, O, Em>,
  options: ActorOptions<I>,
  control: ActorControl,
): Actor<C, E, I, O, Em> {
  return instantiate(machine, options, undefined, control)
}

/** Internal: starts an actor from an already validated checkpoint; see `restoreActor`. */
export function createRestoredActor<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  P extends string,
  V,
>(
  machine: Machine<C, E, I, O, Em, P, V>,
  options: ActorRuntimeOptions,
  resume: PreparedResume,
): Actor<C, E, I, O, Em, P, V> {
  return instantiate(machine, options, resume) as Actor<C, E, I, O, Em, P, V>
}

function instantiate<C, E extends EventObject, I, O, Em extends EventObject>(
  machine: Machine<C, E, I, O, Em>,
  options: InstanceOptions<I>,
  resume?: PreparedResume,
  control?: ActorControl,
): Actor<C, E, I, O, Em> {
  const model = getModel(machine)

  assertImplemented(model, options.effects !== false)
  const sink = options.inspect
  const inspecting = sink !== undefined
  const restoredTerminal =
    resume !== undefined && resume.state.status !== "active"
  const initial = resume
    ? { state: resume.state, effects: [] }
    : initialPlan(model, options.input, inspecting)
  const actorId = inspecting ? `actor-${++nextActorId}` : ""
  const clock = options.clock ?? defaultClock
  const reportFailure = options.reportError ?? reportToHost
  let state: RuntimeState = initial.state
  let committedState = state
  let running = false
  let started = false
  let draining = false
  let terminalNotified = false
  let timerToken = 0
  let sequence = 0
  let executingEffects = false
  let publishing = false
  let cleanupDepth = 0
  const mailbox: {
    event: EventObject
    ownerId?: string
    generation?: object
  }[] = []
  const observers = new Set<Observer<C, E, O>>()
  const emittedListeners = new Map<string, Set<(event: EventObject) => void>>()
  const services = new Map<string, ServiceScope>()
  const timers = new Map<string, TimerScope>()
  const generations = new Map<string, object>()
  const initialEffects = initial.effects
  const quiescentCallbacks: (() => void)[] = []
  const isQuiescent = (): boolean =>
    !draining &&
    !executingEffects &&
    cleanupDepth === 0 &&
    !(running && mailbox.length)
  const flushQuiescent = (): void => {
    while (quiescentCallbacks.length && isQuiescent())
      for (const callback of quiescentCallbacks.splice(0))
        deliver(callback, undefined)
  }

  let current = makeSnapshot<C, E, O>(model, state)

  const inspect = (
    type: string,
    detail?: unknown,
    event?: EventObject,
    fields?: TraceFields,
    snapshot?: Snapshot<C, unknown, O, E>,
  ): void => {
    if (!sink) return
    deliver(sink, {
      version: 1,
      sequence: ++sequence,
      actorId,
      type,
      ...(event ? { event } : {}),
      ...(fields?.nodeId ? { nodeId: fields.nodeId } : {}),
      ...(fields?.transitionId ? { transitionId: fields.transitionId } : {}),
      ...(fields?.invocationId ? { invocationId: fields.invocationId } : {}),
      ...(fields?.result === undefined ? {} : { result: fields.result }),
      ...(snapshot ? { snapshot } : {}),
      ...(detail === undefined ? {} : { detail }),
    })
  }

  const publish = (): void => {
    current = makeSnapshot<C, E, O>(model, state)
    committedState = state

    if (inspecting)
      inspect("snapshot", undefined, undefined, undefined, current)

    const previousPublishing = publishing

    publishing = true
    const published = current

    try {
      for (const observer of observers) {
        deliver(observer.next, published)

        if (current !== published) break
      }
    } finally {
      publishing = previousPublishing
    }
  }

  const notifyComplete = (): void => {
    if (terminalNotified) return
    terminalNotified = true

    for (const observer of observers) deliver(observer.complete, undefined)
    observers.clear()
    emittedListeners.clear()
  }

  /** Returns whether a subscriber's `error` callback received the failure. */
  const notifyError = (error: unknown): boolean => {
    if (terminalNotified) return true
    terminalNotified = true
    let handled = false

    for (const observer of observers) {
      if (observer.error) handled = true
      deliver(observer.error, error)
    }

    observers.clear()
    emittedListeners.clear()

    return handled
  }

  const active = (nodeId: string): boolean => state.active.includes(nodeId)
  const statusIs = (status: RuntimeState["status"]): boolean =>
    state.status === status

  const disposeService = (scope: ServiceScope, reason = "cancelled"): void => {
    if (scope.disposed) return
    cleanupDepth++

    try {
      scope.disposed = true
      scope.controller.abort()
      const dispose = scope.disposer

      scope.disposer = undefined

      try {
        const result: unknown = dispose?.()

        assertSynchronous(result, `${scope.path}.dispose`)
      } finally {
        if (inspecting)
          inspect("service-stop", { reason }, undefined, {
            nodeId: scope.ownerId,
            invocationId: scope.invocationId,
          })
      }
    } finally {
      cleanupDepth--
    }
  }

  const cancelTimer = (timer: TimerScope): void => {
    if (timer.cancelled) return
    cleanupDepth++

    try {
      timer.cancelled = true

      if (timer.handle !== undefined) clock.clearTimeout(timer.handle)
      timers.delete(timer.id)

      if (inspecting)
        inspect("timer-cancel", undefined, undefined, { nodeId: timer.ownerId })
    } finally {
      cleanupDepth--
    }
  }

  const cleanupOwner = (nodeId: string): void => {
    cleanupDepth++

    try {
      generations.delete(nodeId)

      for (const scope of services.values())
        if (scope.ownerId === nodeId) {
          services.delete(scope.invocationId)

          try {
            disposeService(scope)
          } catch (error) {
            fail(error, scope.path)
          }
        }

      for (const timer of timers.values())
        if (timer.ownerId === nodeId) cancelTimer(timer)
    } finally {
      cleanupDepth--
    }
  }

  const cleanupAll = (): void => {
    cleanupDepth++

    try {
      generations.clear()

      for (const scope of services.values()) {
        services.delete(scope.invocationId)

        try {
          disposeService(scope)
        } catch (error) {
          fail(error, scope.path)
        }
      }

      for (const timer of timers.values()) cancelTimer(timer)
    } finally {
      cleanupDepth--
    }
  }

  const fail = (error: unknown, path?: string): void => {
    if (statusIs("stopped") || statusIs("error")) {
      queueMicrotask(() => {
        throw error
      })

      return
    }

    running = false
    mailbox.length = 0
    state = { ...committedState, status: "error", error }
    inspect("error", error)
    cleanupAll()

    if (!statusIs("error")) return
    // An observer with an error callback handles the failure even when it
    // settles on the published error snapshot and unsubscribes (as waitFor does).
    const observed = [...observers].some((observer) => observer.error)

    publish()

    if (!notifyError(error) && !observed)
      deliver(reportFailure, new UnhandledActorError(model.id, path, error))
    flushQuiescent()
  }

  const finish = (): void => {
    if (!statusIs("done")) return
    running = false
    mailbox.length = 0
    cleanupAll()

    if (!statusIs("done")) return
    inspect("completed")
    publish()
    notifyComplete()
  }

  const sendInternal = <InternalEvent extends EventObject>(
    event: InternalEvent,
    ownerId?: string,
    generation?: object,
  ): void => {
    if (!isEvent(event) || !running || state.status !== "active") return
    mailbox.push({ event, ownerId, generation })

    if (inspecting) inspect("event", { accepted: true, internal: true }, event)
    drain()
  }

  const serviceEvent = (scope: ServiceScope, event: EventObject): void => {
    if (
      services.get(scope.invocationId) !== scope ||
      scope.controller.signal.aborted
    )
      return
    sendInternal(event, scope.ownerId, scope.generation)
  }

  const registerDisposer = (
    scope: ServiceScope,
    disposer: () => void,
  ): void => {
    if (scope.disposed || scope.controller.signal.aborted) {
      try {
        const result: unknown = disposer()

        assertSynchronous(result, `${scope.path}.dispose`)
      } catch (error) {
        fail(error, scope.path)
      }

      return
    }

    scope.disposer = disposer
  }

  const stopInvocation = (scope: ServiceScope, reason = "cancelled"): void => {
    if (services.get(scope.invocationId) === scope)
      services.delete(scope.invocationId)

    try {
      disposeService(scope, reason)
    } catch (error) {
      fail(error, scope.path)
    }
  }

  const routeServiceError = (scope: ServiceScope, error: unknown): void => {
    if (
      services.get(scope.invocationId) !== scope ||
      scope.controller.signal.aborted
    )
      return
    const wasDraining = draining

    draining = true

    try {
      const node = model.byId.get(scope.ownerId)

      stopInvocation(scope, "error")
      const event: ErrorActorEvent = {
        type: `relayweave.error.actor.${scope.invocationId}`,
        error,
        actorId: scope.invocationId,
      }

      if (node && invocationEventExists(node, event.type)) {
        if (inspecting)
          inspect("service-error", error, event, {
            nodeId: scope.ownerId,
            invocationId: scope.invocationId,
          })
        sendInternal(event, scope.ownerId, scope.generation)
      } else fail(error, scope.path)
    } finally {
      draining = wasDraining
    }

    drain()
  }

  const startInvocation = (
    node: CompiledNode,
    invocation: CompiledInvocation,
    context: unknown,
    event: EventObject,
    restored?: PreparedInvocation,
  ): void => {
    if (!active(node.id) || options.effects === false) return
    const existing = services.get(invocation.id)

    if (existing) stopInvocation(existing)
    const scope: ServiceScope = {
      invocationId: invocation.id,
      path: invocation.path,
      ownerId: node.id,
      generation: generations.get(node.id)!,
      controller: new AbortController(),
      disposed: false,
    }

    services.set(scope.invocationId, scope)
    const sendBack = (message: EventObject): void =>
      serviceEvent(scope, message)

    if (inspecting)
      inspect("service-start", undefined, event, {
        nodeId: node.id,
        invocationId: invocation.id,
      })

    try {
      const input = restored
        ? restored.persisted.input
        : invocationInput(invocation, context, event)

      scope.input = input
      let source =
        typeof invocation.src === "string"
          ? model.implementations.actors?.[invocation.src]
          : invocation.src

      if (!source)
        throw new TypeError(
          `${invocation.path}.src: missing actor implementation ${String(invocation.src)}`,
        )

      if (control && !isMachine(source))
        source = control.source(source, invocation.id, node.id, input)

      if (isMachine(source)) {
        const child = restored?.child
          ? instantiate(
              source,
              { clock, inspect: sink },
              restored.child,
              control,
            )
          : instantiate(
              source,
              { input, clock, inspect: sink },
              undefined,
              control,
            )

        scope.child = child
        let settled = false
        const subscription = child.subscribe({
          next: (childSnapshot) => {
            if (settled || services.get(scope.invocationId) !== scope) return

            if (childSnapshot.status === "done") {
              const wasDraining = draining

              settled = true
              draining = true

              try {
                if (inspecting)
                  inspect("service-settle", { status: "done" }, undefined, {
                    nodeId: node.id,
                    invocationId: invocation.id,
                  })
                const doneEvent: DoneActorEvent<unknown> = {
                  type: `relayweave.done.actor.${invocation.id}`,
                  output: childSnapshot.output,
                  actorId: invocation.id,
                }

                stopInvocation(scope, "done")
                sendInternal(doneEvent, scope.ownerId, scope.generation)
              } finally {
                draining = wasDraining
              }

              drain()
            }
          },
          error: (error) => {
            if (settled) return
            settled = true
            routeServiceError(scope, error)
          },
        })

        registerDisposer(scope, () => {
          subscription.unsubscribe()
          child.stop()
        })
        child.start()

        return
      }

      if (
        typeof source !== "object" ||
        source === null ||
        !("run" in source) ||
        typeof source.run !== "function"
      )
        throw new TypeError(`${invocation.path}.src: expected actor logic`)
      const logic = source as ActorLogic<unknown, unknown>

      if (logic.logicType !== "promise" && logic.logicType !== "callback")
        throw new TypeError(
          `${invocation.path}.src: unsupported actor logic kind`,
        )
      const result = logic.run(
        input,
        scope.controller.signal,
        sendBack,
        (error) => routeServiceError(scope, error),
      )

      if (logic.logicType === "promise") {
        void Promise.resolve(result).then(
          (output) => {
            if (
              services.get(scope.invocationId) !== scope ||
              scope.controller.signal.aborted
            )
              return
            const wasDraining = draining

            draining = true

            try {
              stopInvocation(scope, "done")

              if (inspecting)
                inspect("service-settle", { status: "done" }, undefined, {
                  nodeId: node.id,
                  invocationId: invocation.id,
                })
              const doneEvent: DoneActorEvent<unknown> = {
                type: `relayweave.done.actor.${invocation.id}`,
                output,
                actorId: invocation.id,
              }

              sendInternal(doneEvent, scope.ownerId, scope.generation)
            } finally {
              draining = wasDraining
            }

            drain()
          },
          (error) => routeServiceError(scope, error),
        )
      } else if (typeof result === "function") {
        registerDisposer(scope, result as () => void)
      } else if (result !== undefined) {
        assertSynchronous(result, `${invocation.path}.setup`)

        throw new TypeError(
          `${invocation.path}: callback setup must synchronously return a disposer or undefined`,
        )
      }
    } catch (error) {
      routeServiceError(scope, error)
    }
  }

  const resolveDelay = (
    after: CompiledAfter,
    context: unknown,
    event: EventObject,
  ): number => {
    const delay = after.delay

    if (typeof delay === "number") return delay
    const implementation = model.implementations.delays?.[delay]

    if (implementation === undefined)
      throw new TypeError(
        `${after.path}.delay: missing delay implementation ${delay}`,
      )

    return typeof implementation === "function"
      ? implementation({ context, event } as ActionArgs<unknown, EventObject>)
      : implementation
  }

  const startTimers = (
    node: CompiledNode,
    context: unknown,
    event: EventObject,
    restored?: readonly PersistedTimer[],
  ): void => {
    if (!active(node.id) || options.effects === false) return

    for (const after of node.afters) {
      const saved = restored?.find((timer) => timer.id === after.id)

      if (restored && !saved) continue
      const delay = saved?.remaining ?? resolveDelay(after, context, event)

      if (!Number.isFinite(delay) || delay < 0)
        throw new RangeError(
          `${after.path}.delay: expected a finite non-negative delay`,
        )
      const prior = timers.get(after.id)

      if (prior) cancelTimer(prior)
      const timer: TimerScope = {
        id: after.id,
        ownerId: node.id,
        token: ++timerToken,
        generation: generations.get(node.id)!,
        cancelled: false,
        delay,
        ...(clock.now === undefined ? {} : { startedAt: clock.now() }),
      }

      if (timer.startedAt !== undefined && !Number.isFinite(timer.startedAt))
        throw new RangeError(
          "clock.now: expected finite monotonic milliseconds",
        )

      timers.set(timer.id, timer)

      if (inspecting)
        inspect("timer-start", { delay }, event, { nodeId: node.id })
      const handle = clock.setTimeout(() => {
        if (
          timer.cancelled ||
          timers.get(timer.id)?.token !== timer.token ||
          !active(node.id)
        )
          return
        const wasDraining = draining

        draining = true

        try {
          timer.cancelled = true
          timers.delete(timer.id)

          if (inspecting)
            inspect("timer-fire", { delay }, undefined, { nodeId: node.id })
          sendInternal(
            { type: after.eventType },
            timer.ownerId,
            timer.generation,
          )
        } finally {
          draining = wasDraining
        }

        drain()
      }, delay)

      timer.handle = handle

      if (timer.cancelled) clock.clearTimeout(handle)
    }
  }

  const startNode = (
    nodeId: string,
    context: unknown,
    event: EventObject,
  ): void => {
    const node = model.byId.get(nodeId)

    if (
      !node ||
      options.effects === false ||
      !statusIs("active") ||
      !active(nodeId)
    )
      return
    generations.set(nodeId, {})

    for (const invocation of node.invocations) {
      startInvocation(node, invocation, context, event)

      if (!running || !statusIs("active")) return
    }

    startTimers(node, context, event)
  }

  const executeEffects = (effects: readonly ExecutionEffect[]): void => {
    executingEffects = true
    let lastExit: Map<string, number> | undefined

    for (let index = 0; index < effects.length; index++) {
      const effect = effects[index]!

      if (effect.type === "start") lastExit ??= new Map()
      else if (effect.type === "exit") lastExit?.set(effect.nodeId, index)
    }

    let actionPath: string | undefined

    try {
      for (let index = 0; index < effects.length; index++) {
        const effect = effects[index]!

        if (state.status === "error" || state.status === "stopped") return

        if (
          effect.type === "entry" ||
          effect.type === "exit" ||
          effect.type === "transition"
        ) {
          inspect(effect.type, undefined, effect.event, effect)

          if (effect.type === "exit") cleanupOwner(effect.nodeId)
        } else if (effect.type === "start") {
          if (inspecting)
            inspect("state-start", undefined, effect.event, {
              nodeId: effect.nodeId,
            })

          if ((lastExit?.get(effect.nodeId) ?? -1) < index)
            startNode(effect.nodeId, effect.context, effect.event)
        } else if (effect.type === "action") {
          if (inspecting) inspect("action", { name: effect.name }, effect.event)

          if (options.effects !== false && !control) {
            actionPath = effect.path
            let result: unknown

            try {
              result = effect.implementation({
                context: effect.context,
                event: effect.event,
              })
            } catch (error) {
              throw explainFrozenContext(error, effect.path)
            }

            assertSynchronous(result, effect.path)
          }
        } else if (effect.type === "emit") {
          inspect("emit", undefined, effect.event)

          if (options.effects !== false)
            for (const listener of emittedListeners.get(effect.event.type) ??
              [])
              deliver(listener, effect.event)
        } else if (effect.type === "raise") {
          inspect("raise", { internal: true }, effect.event)
        } else if (effect.type === "guard") {
          inspect("guard", { guard: effect.guard }, effect.event, effect)
        } else if (effect.type === "no-transition") {
          inspect("no-transition", effect.detail, effect.event)
        } else if (effect.type === "transition-conflict")
          inspect("transition-conflict", effect.detail, effect.event, effect)
        else if (effect.type === "forbidden")
          inspect(
            "forbidden",
            { reason: "explicit forbidden handler" },
            effect.event,
            effect,
          )
      }
    } catch (error) {
      fail(error, actionPath)
    } finally {
      executingEffects = false
    }
  }

  const restoreResources = (): void => {
    if (!resume || options.effects === false || !statusIs("active")) return
    const event = { type: "relayweave.restore" }

    for (const node of model.nodes) {
      const pending = resume.invocations.filter(
        (item) => item.persisted.ownerId === node.id,
      )
      const delayed = resume.timers.filter((timer) => timer.ownerId === node.id)

      if (!pending.length && !delayed.length) continue
      generations.set(node.id, {})

      for (const invocation of pending) {
        const definition = node.invocations.find(
          (item) => item.id === invocation.persisted.id,
        )!

        startInvocation(node, definition, state.context, event, invocation)

        if (!running || !statusIs("active")) return
      }

      startTimers(node, state.context, event, delayed)
    }
  }

  const checkpoint = (): PersistedSnapshot => {
    if (
      !started ||
      executingEffects ||
      cleanupDepth !== 0 ||
      mailbox.length ||
      (draining && !publishing)
    )
      throw new Error(
        "getPersistedSnapshot: checkpoint a started, quiescent actor after its macrostep; defer effect-time persistence",
      )

    if (options.effects === false || control)
      throw new Error(
        "getPersistedSnapshot: simulation actors cannot produce executable checkpoints",
      )
    machineIdentity(model)
    const invocations: PersistedInvocation[] = []

    for (const scope of services.values()) {
      const { source, src } = invocationSource(
        model,
        scope.ownerId,
        scope.invocationId,
      )

      invocations.push({
        id: scope.invocationId,
        ownerId: scope.ownerId,
        src,
        logicType: "logicType" in source ? source.logicType : "machine",
        ...(scope.input === undefined
          ? {}
          : {
              input: jsonValue(
                scope.input,
                `snapshot.invocations.${scope.invocationId}.input`,
              ),
            }),
        ...(scope.child === undefined
          ? {}
          : { snapshot: scope.child.getPersistedSnapshot() }),
      })
    }

    const delayed: PersistedTimer[] = []

    for (const timer of timers.values()) {
      if (!clock.now || timer.startedAt === undefined)
        throw new Error(
          "getPersistedSnapshot: clock.now() is required for pending timer checkpoints",
        )
      const now = clock.now()

      if (!Number.isFinite(now) || now < timer.startedAt)
        throw new RangeError(
          "clock.now: expected finite nondecreasing milliseconds",
        )
      delayed.push({
        id: timer.id,
        ownerId: timer.ownerId,
        remaining: Math.max(0, timer.delay - (now - timer.startedAt)),
      })
    }

    return persistState(model, state, invocations, delayed)
  }

  const actor = {
    start() {
      if (
        started ||
        (!restoredTerminal && (statusIs("stopped") || statusIs("error")))
      )
        return this
      started = true
      running = statusIs("active")

      draining = true

      try {
        if (inspecting) inspect("created", { machineId: model.id })
        inspect("started")

        if (resume) {
          if (inspecting)
            inspect("restored", { machineId: model.id, checkpointVersion: 1 })
          restoreResources()
        } else executeEffects(initialEffects)

        if (statusIs("done")) finish()
        else if (statusIs("active")) publish()
        else if (restoredTerminal) {
          publish()

          if (statusIs("error")) notifyError(state.error)
          else notifyComplete()
        }
      } catch (error) {
        fail(error)
      } finally {
        draining = false
      }

      drain()

      return this
    },
    stop() {
      if (statusIs("done") || statusIs("error") || statusIs("stopped"))
        return this
      running = false
      mailbox.length = 0
      cleanupAll()

      if (statusIs("error")) return this
      state = { ...state, status: "stopped" }
      inspect("stopped")
      publish()
      notifyComplete()
      flushQuiescent()

      return this
    },
    send(event: E) {
      if (!isEvent(event))
        throw new TypeError("event: expected an object with a string type")

      if (state.status !== "active" || (started && !running)) {
        if (inspecting) inspect("event", { accepted: false }, event)

        return
      }

      mailbox.push({ event })

      if (inspecting)
        inspect(
          "event",
          started ? { accepted: true } : { accepted: true, queued: true },
          event,
        )

      if (started) drain()
    },
    getSnapshot() {
      return current
    },
    getPersistedSnapshot: checkpoint,
    subscribe(
      observer:
        | ((snapshot: Snapshot<C, unknown, O, E>) => void)
        | Observer<C, E, O>,
    ): Subscription {
      const normalized: Observer<C, E, O> =
        typeof observer === "function" ? { next: observer } : observer

      if (state.status === "active" || (!started && state.status === "done"))
        observers.add(normalized)

      if (started || state.status === "error" || state.status === "stopped")
        deliver(normalized.next, current)

      if (state.status === "error") deliver(normalized.error, state.error)
      else if (
        (started && state.status === "done") ||
        state.status === "stopped"
      )
        deliver(normalized.complete, undefined)

      return {
        unsubscribe: () => {
          observers.delete(normalized)
        },
      }
    },
    on<T extends Em["type"]>(
      type: T,
      listener: (event: EventFor<Em, T>) => void,
    ): Subscription {
      const listeners =
        emittedListeners.get(type) ?? new Set<(event: EventObject) => void>()

      listeners.add(listener as (event: EventObject) => void)
      emittedListeners.set(type, listeners)

      return {
        unsubscribe: () => {
          listeners.delete(listener as (event: EventObject) => void)
        },
      }
    },
  }

  internalsRegistry.set(actor, {
    version: model.version,
    whenQuiescent: (callback) => {
      quiescentCallbacks.push(callback)
      flushQuiescent()
    },
  })

  function drain(): void {
    runDrain()
    flushQuiescent()
  }

  function runDrain(): void {
    if (draining || !running || !statusIs("active")) return
    draining = true

    try {
      while (mailbox.length && statusIs("active")) {
        if (!running) break

        const message = mailbox.shift()!

        if (
          message.ownerId &&
          generations.get(message.ownerId) !== message.generation
        )
          continue
        const event = message.event
        let plan: ReturnType<typeof nextPlan>

        try {
          control?.beforeStep()
          plan = nextPlan(model, state, event, inspecting)
        } catch (error) {
          fail(error)
          break
        }

        state = plan.state
        executeEffects(plan.effects)

        if (statusIs("error") || statusIs("stopped")) break

        if (statusIs("done")) {
          finish()
          break
        }

        // A step that changed nothing observable keeps the current snapshot and notifies no
        // one, so selectors, React renders and checkpoint writes are skipped.
        if (
          sameState(state, committedState) &&
          !changesResources(model, plan.effects)
        )
          committedState = state
        else publish()
      }
    } finally {
      draining = false
    }
  }

  return actor
}
