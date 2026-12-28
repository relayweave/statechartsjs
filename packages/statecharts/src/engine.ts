import type {
  ActorImplementations,
  RegisteredMachine,
  RegisteredMachineConfig,
  SetupImplementations,
  RegisteredKeys,
  SetupResult,
  SetupOptions,
  SetupTypes,
  TypeFirstSetup,
} from "./registered.js"
import type {
  ActionArgs,
  ActionRef,
  ActorLogic,
  ActorSource,
  AssignDescriptor,
  ContextAssignment,
  DoneStateEvent,
  Effect,
  EmitAction,
  EventObject,
  GraphEdge,
  GraphModel,
  Implementations,
  ImplementationNames,
  Machine,
  MachineConfig,
  RaiseAction,
  ReadonlyContext,
  Snapshot,
  StateConfig,
  TransitionResult,
} from "./types.js"
import { assertSynchronous, isEvent, isRecord } from "./validation.js"
import { deepFreeze, explainFrozenContext, freezeSpread } from "./freeze.js"
import { validateStaticContext } from "./static-context.js"
import { validateEventMap } from "./events.js"
import type { EventMap, SetupEvents } from "./events.js"

type Config = StateConfig<unknown, EventObject, EventObject>
type Implementation = (args: ActionArgs<unknown, EventObject>) => void
type Kind = "atomic" | "compound" | "parallel" | "final" | "history"
/** A guard, action, actor or delay referenced by name; resolved against implementations. */
export interface ImplementationReference {
  readonly kind: "action" | "guard" | "actor" | "delay"
  readonly name: string
  /** Definition path of the referencing field, e.g. `machine.states.a.on.GO.guard`. */
  readonly path: string
}
/** A `invoke` entry after compilation; `path` locates it in the machine definition. */
export interface CompiledInvocation {
  readonly id: string
  readonly path: string
  readonly src: string | ActorSource
  readonly input?: unknown
}
/** A named or numeric `after` delay after compilation. */
export interface CompiledAfter {
  readonly id: string
  readonly path: string
  readonly eventType: string
  readonly delay: number | string
}
/** One transition alternative of an event, `always`, `after` or `onDone` handler. */
export interface CompiledTransition {
  readonly id: string
  readonly path: string
  readonly source: CompiledNode
  readonly targets: readonly CompiledNode[]
  readonly guard?:
    | string
    | ((args: ActionArgs<unknown, EventObject>) => boolean)
  readonly actions: readonly ActionRef<unknown, EventObject>[]
  readonly reenter: boolean
  readonly forbidden: boolean
}
/** A state after compilation, with definition path, parent/children and its handlers. */
export interface CompiledNode {
  readonly id: string
  readonly key: string
  readonly path: string
  readonly index: number
  readonly depth: number
  readonly type: Kind
  readonly parent?: CompiledNode
  readonly config: Config
  readonly entry: readonly ActionRef<unknown, EventObject>[]
  readonly exit: readonly ActionRef<unknown, EventObject>[]
  readonly tags: readonly string[]
  children: CompiledNode[]
  initial?: CompiledNode
  historyTarget?: CompiledNode
  readonly invocations: CompiledInvocation[]
  readonly afters: CompiledAfter[]
  readonly transitions: Map<string, readonly CompiledTransition[]>
}
/** The immutable compiled form of a machine definition plus the implementations it runs with. */
export interface CompiledModel {
  readonly id: string
  readonly version?: string
  readonly root: CompiledNode
  readonly nodes: readonly CompiledNode[]
  readonly byId: ReadonlyMap<string, CompiledNode>
  readonly references: readonly ImplementationReference[]
  readonly implementations: Implementations<unknown, EventObject, EventObject>
  graph: GraphModel
  readonly snapshots: WeakMap<object, RuntimeState>
  /** Configurations seen so far, keyed by their joined state ids; see `configuration`. */
  readonly configurations: Map<string, Configuration>
  /** The same configurations keyed by the `active` array a state carries. */
  readonly configurationsByIds: WeakMap<readonly string[], Configuration>
}
/**
 * Everything derived only from which states are active. States and snapshots in the same
 * configuration share one instance, so an event that keeps the configuration allocates none
 * of it again.
 */
export interface Configuration {
  /** Active state ids in document order; frozen and shared by every state in this configuration. */
  readonly ids: readonly string[]
  readonly idSet: ReadonlySet<string>
  readonly nodes: readonly CompiledNode[]
  readonly nodeSet: ReadonlySet<CompiledNode>
  /** Non-root compound and parallel states that are complete, last in document order first. */
  readonly complete: readonly CompiledNode[]
  readonly rootComplete: boolean
  readonly value: unknown
  readonly tags: ReadonlySet<string>
  readonly matches: (
    expected: string | Readonly<Record<string, unknown>>,
  ) => boolean
  readonly hasTag: (tag: string) => boolean
  readonly getMeta: () => Record<string, unknown>
  /** Per-transition targets and exits from this configuration. */
  readonly plans: Map<CompiledTransition, TransitionPlan>
  /** Structural outcome of each selection taken from this configuration. */
  readonly outcomes: Map<unknown, Outcome>
  /** What each history state records when its owner is exited from this configuration. */
  readonly recordings: Map<CompiledNode, readonly string[]>
}
/** Everything a snapshot is derived from: configuration, history, context and terminal data. */
export interface RuntimeState {
  readonly context: unknown
  readonly active: readonly string[]
  readonly history: Readonly<Record<string, readonly string[]>>
  readonly completed: readonly string[]
  readonly status: "active" | "done" | "stopped" | "error"
  readonly output?: unknown
  readonly error?: unknown
}
/** Side effect planned by a macrostep, in execution order; the actor interprets these. */
export type ExecutionEffect =
  | {
      readonly type: "entry" | "exit"
      readonly nodeId: string
      readonly event: EventObject
    }
  | {
      readonly type: "start"
      readonly nodeId: string
      readonly context: unknown
      readonly event: EventObject
    }
  | {
      readonly type: "action"
      readonly path: string
      readonly name: string
      readonly implementation: Implementation
      readonly context: unknown
      readonly event: EventObject
    }
  | { readonly type: "emit" | "raise"; readonly event: EventObject }
  | {
      readonly type: "guard"
      readonly nodeId: string
      readonly transitionId: string
      readonly result: boolean
      readonly event: EventObject
      readonly guard: string
    }
  | {
      readonly type: "transition" | "forbidden"
      readonly nodeId: string
      readonly transitionId: string
      readonly event: EventObject
    }
  | {
      readonly type: "transition-conflict"
      readonly nodeId: string
      readonly transitionId: string
      readonly event: EventObject
      readonly detail: {
        readonly winner: string
        readonly reason: "overlapping exit sets"
      }
    }
  | {
      readonly type: "no-transition"
      readonly event: EventObject
      readonly detail: unknown
    }
/** Result of planning one macrostep: the next state and the effects to run for it. */
export interface EnginePlan {
  readonly state: RuntimeState
  readonly effects: readonly ExecutionEffect[]
}

const models = new WeakMap<object, CompiledModel>()
const noTransitions: CompiledTransition[] = []

Object.freeze(noTransitions)
const stateFields: Readonly<Record<string, true>> = {
  id: true,
  version: true,
  initial: true,
  type: true,
  history: true,
  target: true,
  states: true,
  on: true,
  always: true,
  onDone: true,
  entry: true,
  exit: true,
  invoke: true,
  after: true,
  tags: true,
  meta: true,
  output: true,
  context: true,
}
const transitionFields: Readonly<Record<string, true>> = {
  target: true,
  guard: true,
  actions: true,
  reenter: true,
}
const invokeFields: Readonly<Record<string, true>> = {
  id: true,
  src: true,
  input: true,
  onDone: true,
  onError: true,
}
const kinds: Readonly<Record<string, true>> = {
  atomic: true,
  compound: true,
  parallel: true,
  final: true,
  history: true,
}
const historyExecutionFields = [
  "on",
  "entry",
  "exit",
  "invoke",
  "after",
  "always",
  "onDone",
  "output",
] as const
const finalExecutionFields = [
  "on",
  "invoke",
  "after",
  "always",
  "onDone",
] as const

function fail(path: string, message: string): never {
  throw new TypeError(`${path}: ${message}`)
}

function actionReferences(
  references: ImplementationReference[],
  actions: readonly unknown[],
  path: string,
): void {
  for (const action of actions)
    if (typeof action === "string")
      references.push({ kind: "action", name: action, path })
}

function fields(
  value: Record<string, unknown>,
  allowed: Readonly<Record<string, true>>,
  path: string,
): void {
  for (const key of Object.keys(value))
    if (!Object.hasOwn(allowed, key))
      fail(`${path}.${key}`, "unsupported field")
}

function list<T>(value: T | readonly T[] | undefined): readonly T[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value as T]
}

function actionLabel(value: unknown): string {
  if (typeof value === "string") return value

  if (typeof value === "function") return value.name || "inline"

  if (isRecord(value) && typeof value.type === "string") return value.type

  return "inline"
}

function actionList(
  value: unknown,
  path: string,
): readonly ActionRef<unknown, EventObject>[] {
  const result = list(value)

  for (const item of result) {
    if (typeof item === "string" || typeof item === "function") continue

    if (
      !isRecord(item) ||
      !["relayweave.assign", "relayweave.raise", "relayweave.emit"].includes(
        String(item.type),
      )
    )
      fail(path, "expected named/inline action or supported action helper")
  }

  return result as readonly ActionRef<unknown, EventObject>[]
}

function inside(node: CompiledNode, ancestor: CompiledNode): boolean {
  for (
    let current: CompiledNode | undefined = node;
    current;
    current = current.parent
  )
    if (current === ancestor) return true

  return false
}

function childAt(
  node: CompiledNode,
  keys: readonly string[],
  path: string,
): CompiledNode {
  let current = node

  for (const key of keys) {
    const child = current.children.find((candidate) => candidate.key === key)

    if (!child)
      fail(
        path,
        `unknown state target segment ${JSON.stringify(key)} beneath ${current.id}`,
      )
    current = child
  }

  return current
}

function target(
  model: CompiledModel,
  source: CompiledNode,
  value: string,
  path: string,
): CompiledNode {
  if (!value) fail(path, "target must not be empty")

  if (value.startsWith("#")) {
    const absolute = value.slice(1)
    const exact = model.byId.get(absolute)

    if (exact) return exact
    let anchor: CompiledNode | undefined

    for (const node of model.nodes) {
      if (
        (anchor === undefined || node.id.length > anchor.id.length) &&
        absolute.startsWith(node.id) &&
        absolute[node.id.length] === "."
      )
        anchor = node
    }

    if (!anchor) fail(path, `unknown absolute target ${value}`)

    return childAt(
      anchor,
      absolute.slice(anchor.id.length + 1).split("."),
      path,
    )
  }

  return childAt(
    value.startsWith(".") ? source : (source.parent ?? source),
    value.replace(/^\./, "").split("."),
    path,
  )
}

function compile(
  config: Config,
  implementations: Implementations<unknown, EventObject, EventObject>,
): CompiledModel {
  if (!isRecord(config)) fail("machine", "expected configuration object")
  const nodes: CompiledNode[] = []
  const byId = new Map<string, CompiledNode>()
  const invokeIds = new Set<string>()
  const references: ImplementationReference[] = []
  const id = config.id ?? "machine"

  if (typeof id !== "string" || !id)
    fail("machine.id", "expected nonempty string")
  const build = (
    raw: unknown,
    key: string,
    parent: CompiledNode | undefined,
    path: string,
  ): CompiledNode => {
    if (!isRecord(raw)) fail(path, "expected state configuration object")
    fields(raw, stateFields, path)

    if (
      raw.version !== undefined &&
      (parent || typeof raw.version !== "string" || !raw.version)
    ) {
      fail(
        `${path}.version`,
        "expected a nonempty version on the machine root only",
      )
    }

    const value = raw as Config

    if (parent && Object.hasOwn(value, "context"))
      fail(`${path}.context`, "context belongs to the machine root")

    if (
      !parent &&
      raw.context !== undefined &&
      typeof raw.context !== "function"
    )
      validateStaticContext(raw.context, `${path}.context`)
    const type =
      value.type ??
      (value.states && Object.keys(value.states).length ? "compound" : "atomic")

    if (!Object.hasOwn(kinds, type))
      fail(`${path}.type`, "unsupported state kind")

    if (type === "history")
      for (const field of historyExecutionFields) {
        if (value[field] !== undefined)
          fail(
            `${path}.${field}`,
            "history is a structural pseudostate and cannot execute behavior",
          )
      }

    if (type === "final")
      for (const field of finalExecutionFields) {
        if (value[field] !== undefined)
          fail(
            `${path}.${field}`,
            "final states cannot handle events or own services/timers",
          )
      }

    if (
      value.onDone !== undefined &&
      (!parent || (type !== "compound" && type !== "parallel"))
    )
      fail(
        `${path}.onDone`,
        "onDone belongs to a non-root compound or parallel state",
      )

    if (parent && value.output !== undefined && type !== "final")
      fail(`${path}.output`, "output belongs to the root or a final state")
    const nodeId = value.id ?? (parent ? `${parent.id}.${key}` : id)

    if (typeof nodeId !== "string" || !nodeId)
      fail(`${path}.id`, "expected nonempty string")

    if (byId.has(nodeId)) fail(`${path}.id`, `duplicate state id ${nodeId}`)
    const entry = Object.freeze([...actionList(value.entry, `${path}.entry`)])
    const exit = Object.freeze([...actionList(value.exit, `${path}.exit`)])

    actionReferences(references, entry, `${path}.entry`)
    actionReferences(references, exit, `${path}.exit`)
    const tags = Object.freeze([...list(value.tags)])
    const node: CompiledNode = {
      id: nodeId,
      key,
      path,
      type,
      index: nodes.length,
      depth: parent ? parent.depth + 1 : 0,
      ...(parent ? { parent } : {}),
      config: { ...value },
      entry,
      exit,
      tags,
      children: [],
      invocations: [],
      afters: [],
      transitions: new Map(),
    }

    nodes.push(node)
    byId.set(nodeId, node)

    if (tags.some((tag) => typeof tag !== "string"))
      fail(`${path}.tags`, "expected strings")

    if (value.meta !== undefined && !isRecord(value.meta))
      fail(`${path}.meta`, "expected metadata object")

    if (value.states !== undefined && !isRecord(value.states))
      fail(`${path}.states`, "expected child state map")

    for (const [childKey, childConfig] of Object.entries(value.states ?? {})) {
      if (!childKey || childKey.includes("."))
        fail(
          `${path}.states`,
          "state keys must be nonempty and cannot contain dots",
        )
      node.children.push(
        build(childConfig, childKey, node, `${path}.states.${childKey}`),
      )
    }

    const realChildren = node.children.filter(
      (child) => child.type !== "history",
    )

    if (
      (type === "atomic" || type === "final" || type === "history") &&
      node.children.length
    )
      fail(`${path}.states`, `${type} states cannot have children`)

    if (type === "compound") {
      if (typeof value.initial !== "string")
        fail(`${path}.initial`, "compound state requires an initial child")
      node.initial = node.children.find((child) => child.key === value.initial)

      if (!node.initial)
        fail(
          `${path}.initial`,
          `unknown child ${JSON.stringify(value.initial)}; expected one of ${node.children
            .map((child) => JSON.stringify(child.key))
            .join(", ")}`,
        )
    } else if (value.initial !== undefined)
      fail(
        `${path}.initial`,
        node.children.length === 0 && type === "atomic"
          ? `initial ${JSON.stringify(value.initial)} has no child state to start in because ${path}.states is ${value.states === undefined ? "missing" : "empty"}; add the child states or remove initial`
          : `initial is only valid on compound states, but this state is ${type}`,
      )

    if (type === "parallel" && realChildren.length === 0)
      fail(`${path}.states`, "parallel state needs regions")

    if (type === "history" && !parent)
      fail(path, "history state requires a parent")

    if (
      value.history !== undefined &&
      (type !== "history" || !["shallow", "deep"].includes(value.history))
    )
      fail(
        `${path}.history`,
        "expected shallow/deep history on a history state",
      )

    if (value.target !== undefined && type !== "history")
      fail(`${path}.target`, "default target belongs to a history state")

    for (const [index, invocation] of list(value.invoke).entries()) {
      const invokePath = `${path}.invoke[${index}]`

      if (!isRecord(invocation)) fail(invokePath, "expected invocation object")
      fields(invocation, invokeFields, invokePath)
      const invocationId = invocation.id ?? `${node.id}:invoke:${index}`

      if (typeof invocationId !== "string" || !invocationId)
        fail(`${invokePath}.id`, "expected nonempty string")

      if (invokeIds.has(invocationId))
        fail(`${invokePath}.id`, `duplicate invocation id ${invocationId}`)

      if (
        typeof invocation.src !== "string" &&
        (!isRecord(invocation.src) ||
          !("logicType" in invocation.src || "getGraph" in invocation.src))
      )
        fail(
          `${invokePath}.src`,
          "expected registered actor name or actor logic",
        )
      invokeIds.add(invocationId)
      node.invocations.push({
        id: invocationId,
        path: invokePath,
        src: invocation.src as CompiledInvocation["src"],
        input: invocation.input,
      })

      if (typeof invocation.src === "string")
        references.push({
          kind: "actor",
          name: invocation.src,
          path: `${invokePath}.src`,
        })
    }

    return node
  }

  const root = build(config, id, undefined, "machine")
  const model: CompiledModel = {
    id,
    ...(typeof root.config === "object" &&
    root.config !== null &&
    "version" in root.config &&
    root.config.version !== undefined
      ? { version: String(root.config.version) }
      : {}),
    root,
    nodes,
    byId,
    references,
    implementations,
    graph: { version: 2, id, nodes: [], edges: [] },
    snapshots: new WeakMap(),
    configurations: new Map(),
    configurationsByIds: new WeakMap(),
  }
  const edges: GraphEdge[] = []
  const add = (
    node: CompiledNode,
    event: string,
    raw: unknown,
    path: string,
    metadata: Pick<GraphEdge, "kind"> &
      Partial<Pick<GraphEdge, "delay" | "invocationId">> = { kind: "event" },
  ): void => {
    const choices = raw === undefined ? [undefined] : list(raw)
    const transitions = choices.map((choice, index): CompiledTransition => {
      const transitionId = JSON.stringify([
        node.id,
        event,
        metadata.kind,
        index,
      ])

      const forbidden = choice === undefined
      const value = forbidden
        ? {}
        : typeof choice === "string"
          ? { target: choice }
          : choice

      if (!isRecord(value))
        fail(
          path,
          "expected target, transition object, or ordered alternatives",
        )
      fields(value, transitionFields, path)

      if (
        value.guard !== undefined &&
        typeof value.guard !== "string" &&
        typeof value.guard !== "function"
      )
        fail(`${path}.guard`, "expected named or inline guard")

      if (value.reenter !== undefined && typeof value.reenter !== "boolean")
        fail(`${path}.reenter`, "expected boolean")
      const targets = list(value.target).map((item): CompiledNode => {
        if (typeof item !== "string")
          fail(`${path}.target`, "expected target string")

        return target(model, node, item, `${path}.target`)
      })

      for (let i = 0; i < targets.length; i++)
        for (let j = i + 1; j < targets.length; j++) {
          const a = targets[i]!
          const b = targets[j]!
          let common: CompiledNode | undefined = a

          while (common && !inside(b, common)) common = common.parent

          if (common?.type !== "parallel" || common === a || common === b)
            fail(
              `${path}.target`,
              "multiple targets must address distinct parallel regions",
            )
        }

      const tr: CompiledTransition = {
        id: transitionId,
        path,
        source: node,
        targets,
        guard: value.guard as CompiledTransition["guard"],
        actions: actionList(value.actions, `${path}.actions`),
        reenter: value.reenter === true,
        forbidden,
      }

      if (typeof tr.guard === "string")
        references.push({
          kind: "guard",
          name: tr.guard,
          path: `${path}.guard`,
        })
      actionReferences(references, tr.actions, `${path}.actions`)

      edges.push({
        id: tr.id,
        source: node.id,
        targets: targets.map((item) => item.id),
        event: event || "always",
        ...metadata,
        order: index,
        forbidden,
        ...(tr.guard
          ? {
              guard:
                typeof tr.guard === "string"
                  ? tr.guard
                  : tr.guard.name || "inline",
            }
          : {}),
        actions: tr.actions.map(actionLabel),
        reenter: tr.reenter,
      })

      return tr
    })

    node.transitions.set(event, transitions)
  }

  for (const node of nodes) {
    const path = node.path

    if (node.config.target !== undefined) {
      if (typeof node.config.target !== "string")
        fail(`${path}.target`, "expected history default target string")
      node.historyTarget = target(
        model,
        node,
        node.config.target,
        `${path}.target`,
      )

      if (
        node.historyTarget === node ||
        !node.parent ||
        !inside(node.historyTarget, node.parent)
      )
        fail(`${path}.target`, "history default must be within its parent")
    }

    if (node.type === "history" && !node.historyTarget && !node.parent?.initial)
      fail(
        `${path}.target`,
        "history needs an explicit default or parent initial",
      )

    if (node.config.on !== undefined && !isRecord(node.config.on))
      fail(`${path}.on`, "expected event handler map")

    for (const [event, handler] of Object.entries(node.config.on ?? {})) {
      if (!event || (event.includes("*") && event !== "*"))
        fail(
          `${path}.on.${event}`,
          "only exact events and full wildcard are supported",
        )
      add(node, event, handler, `${path}.on.${event}`)
    }

    if (node.config.always !== undefined)
      add(node, "", node.config.always, `${path}.always`, { kind: "always" })

    if (node.config.onDone !== undefined)
      add(
        node,
        `relayweave.done.state.${node.id}`,
        node.config.onDone,
        `${path}.onDone`,
        { kind: "done" },
      )

    for (const [index, invocation] of list(node.config.invoke).entries()) {
      const compiled = node.invocations[index]!

      if (invocation.onDone !== undefined)
        add(
          node,
          `relayweave.done.actor.${compiled.id}`,
          invocation.onDone,
          `${path}.invoke[${index}].onDone`,
          { kind: "done", invocationId: compiled.id },
        )

      if (invocation.onError !== undefined)
        add(
          node,
          `relayweave.error.actor.${compiled.id}`,
          invocation.onError,
          `${path}.invoke[${index}].onError`,
          { kind: "error", invocationId: compiled.id },
        )
    }

    if (node.config.after !== undefined && !isRecord(node.config.after))
      fail(`${path}.after`, "expected delay map")

    for (const [key, handler] of Object.entries(node.config.after ?? {})) {
      const numeric = Number(key)
      const delay =
        key.trim() !== "" && Number.isFinite(numeric) ? numeric : key

      if (typeof delay === "number" && delay < 0)
        fail(`${path}.after.${key}`, "delay must be nonnegative")
      const timerIdentity = `relayweave.after.${JSON.stringify([node.id, key])}`

      node.afters.push({
        id: timerIdentity,
        path: `${path}.after.${key}`,
        eventType: timerIdentity,
        delay,
      })

      if (typeof delay === "string")
        references.push({
          kind: "delay",
          name: delay,
          path: `${path}.after.${key}`,
        })
      add(node, timerIdentity, handler, `${path}.after.${key}`, {
        kind: "after",
        delay,
      })
    }
  }

  for (const node of nodes) {
    if (node.type === "history") resolvedTargets(model, node, {})
  }

  model.graph = {
    version: 2,
    id,
    nodes: nodes.map((node) => ({
      id: node.id,
      key: node.key,
      ...(node.parent ? { parent: node.parent.id } : {}),
      type: node.type,
      ...(node.initial ? { initial: node.initial.key } : {}),
      ...(node.type === "history"
        ? { history: node.config.history ?? "shallow" }
        : {}),
      ...(node.historyTarget ? { historyTarget: node.historyTarget.id } : {}),
      tags: node.tags,
      ...(node.config.meta ? { meta: node.config.meta } : {}),
      entry: node.entry.map(actionLabel),
      exit: node.exit.map(actionLabel),
      invokes: node.invocations.map((invocation) => ({
        id: invocation.id,
        src:
          typeof invocation.src === "string"
            ? invocation.src
            : "logicType" in invocation.src
              ? invocation.src.logicType
              : invocation.src.id,
      })),
    })),
    edges,
  }

  return model
}

/** Returns the compiled model of a machine created by `createMachine`/`setup`. Throws otherwise. */
export function getModel(machine: object): CompiledModel {
  const model = models.get(machine)

  if (!model) fail("machine", "not a compiled Relayweave machine")

  return model
}

function describeMissing(
  model: CompiledModel,
  services: boolean,
  seen: Set<CompiledModel>,
  lines: string[],
): void {
  if (seen.has(model)) return
  seen.add(model)
  const { implementations } = model
  const missing: string[] = []

  for (const reference of model.references) {
    if (!services && (reference.kind === "actor" || reference.kind === "delay"))
      continue
    const available = implementations[`${reference.kind}s`]

    if (available?.[reference.name] === undefined)
      missing.push(
        `  ${reference.kind} ${JSON.stringify(reference.name)} (${reference.path})`,
      )
  }

  if (missing.length)
    lines.push(`machine ${JSON.stringify(model.id)}:`, ...missing)

  if (!services) return

  for (const node of model.nodes)
    for (const invocation of node.invocations) {
      const source =
        typeof invocation.src === "string"
          ? implementations.actors?.[invocation.src]
          : invocation.src
      const child = source ? models.get(source) : undefined

      if (child) describeMissing(child, services, seen, lines)
    }
}

/**
 * Throws one error naming every guard, action, actor and delay the machine (and the machines it
 * invokes) references without an implementation. Simulation actors that run no services or
 * timers skip actors and delays.
 */
export function assertImplemented(
  model: CompiledModel,
  services: boolean,
): void {
  const lines: string[] = []

  describeMissing(model, services, new Set(), lines)

  if (lines.length)
    throw new TypeError(
      `${lines.join("\n")}\nMissing implementations: provide them through setup({ ... }), createMachine(config, implementations) or machine.provide(implementations) before creating an actor.`,
    )
}

/**
 * Compiles a machine definition without `setup`: the quick form for small machines and
 * for definitions assembled at runtime. States, targets, guards, actions and services are
 * validated when the machine is created; implementations referenced by name are checked when
 * you create an actor.
 *
 * Types are only as precise as you make them. TypeScript cannot infer the context for
 * callbacks such as `assign` from the `context` field, and there is no way to declare events,
 * so pass explicit type arguments (`createMachine<Context, Event>(...)`) or, better, declare
 * the contract once with `setup<Contract>()` to get checked events, names, targets and
 * state paths.
 *
 * @typeParam C Context type. @typeParam E Event union. @typeParam I Input type of `createActor`.
 * @typeParam O Output type produced at a final state. @typeParam Em Events published with `emit`.
 * @param config The state definition, plus `context`, `output` and `version` at the root.
 * @param implementations Named actions, guards, services and delays the definition refers to.
 * @returns A machine to run with `createActor`, or to replace implementations on with `provide`.
 * @example
 * const toggle = createMachine<{ count: number }, { type: "TOGGLE" }>({
 *   context: { count: 0 },
 *   initial: "off",
 *   states: { off: { on: { TOGGLE: "on" } }, on: { on: { TOGGLE: "off" } } },
 * })
 */
export function createMachine<
  C = Record<string, never>,
  E extends EventObject = EventObject,
  I = unknown,
  O = unknown,
  Em extends EventObject = EventObject,
  S extends ActorSource | string = ActorLogic<unknown, void> | string,
>(
  config: MachineConfig<C, E, I, O, Em, S>,
  implementations: Implementations<C, E, Em> = {},
): Machine<C, E, I, O, Em> {
  const model = compile(
    config as unknown as Config,
    implementations as unknown as Implementations<
      unknown,
      EventObject,
      EventObject
    >,
  )
  const machine: Machine<C, E, I, O, Em> = {
    id: model.id,
    config,
    provide(next) {
      return createMachine<C, E, I, O, Em, S>(config, {
        actions: { ...implementations.actions, ...next.actions },
        guards: { ...implementations.guards, ...next.guards },
        actors: { ...implementations.actors, ...next.actors },
        delays: { ...implementations.delays, ...next.delays },
      })
    },
    getGraph: () => model.graph,
  }

  models.set(machine, model)

  return machine
}

/**
 * Declares a machine's types once, then checks everything that refers to them. Call it with
 * a contract type argument (`context`, `events`, `input`, `output`, `emitted`), then call the
 * result with the runtime options:
 *
 * ```ts
 * const machine = setup<{ context: Cart; input: CartInput }>()({
 *   events: { ADD: payload<{ sku: string }>(), CLEAR: event() },
 *   actors: { load: fromPromise<Cart, CartInput>(async ({ input }) => fetchCart(input)) },
 * }).createMachine({ ... })
 * ```
 *
 * Event payloads, named actions, guards, delays and services, transition targets, state paths
 * and `provide` replacements are then compile-time checked. These are types only: validate
 * data from outside your program before you send it.
 *
 * @typeParam T The contract. A key other than the five contract keys is a compile error.
 */
export function setup<
  T extends SetupTypes & UnknownContractKeys<T> = {},
>(): TypeFirstSetup<T>
/**
 * Single-call form of `setup`: declare the contract as `types: {} as { ... }` inside the
 * options. Prefer `setup<Contract>()({ ... })`, which needs no assertion. Do not pass explicit
 * type arguments to this form; TypeScript then cannot infer the event map.
 *
 * @param options The `types` contract plus `events`, `actors`, `actions`, `guards` and `delays`.
 */
export function setup<
  C = Record<string, never>,
  E extends EventObject = EventObject,
  I = unknown,
  O = unknown,
  Em extends EventObject = EventObject,
  A extends ActorImplementations = {},
  Actions extends Readonly<Record<string, unknown>> = {},
  Guards extends Readonly<Record<string, unknown>> = {},
  Delays extends Readonly<Record<string, unknown>> = {},
  M extends EventMap = {},
>(
  options: SetupOptions<C, E, I, O, Em, A, Actions, Guards, Delays, M>,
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
export function setup<
  C = Record<string, never>,
  E extends EventObject = EventObject,
  I = unknown,
  O = unknown,
  Em extends EventObject = EventObject,
  A extends ActorImplementations = {},
  Actions extends Readonly<Record<string, unknown>> = {},
  Guards extends Readonly<Record<string, unknown>> = {},
  Delays extends Readonly<Record<string, unknown>> = {},
  M extends EventMap = {},
>(
  options?: SetupOptions<C, E, I, O, Em, A, Actions, Guards, Delays, M>,
): unknown {
  if (options === undefined) return setup

  if (options.events !== undefined)
    validateEventMap(options.events, options.types)
  type Events = SetupEvents<E, M>

  type Names = ImplementationNames<
    RegisteredKeys<Actions>,
    RegisteredKeys<Guards>,
    RegisteredKeys<Delays>
  >
  function createConfiguredMachine<
    S extends ActorSource | string = ActorSource | string,
  >(
    config: RegisteredMachineConfig<C, Events, I, O, Em, A, S, Names>,
  ): RegisteredMachine<C, Events, I, O, Em, A, Names>
  function createConfiguredMachine<
    S extends ActorSource | string = ActorSource | string,
  >(
    config: RegisteredMachineConfig<C, Events, I, O, Em, A, S, Names>,
  ): RegisteredMachine<C, Events, I, O, Em, A, Names> {
    return createMachine<C, Events, I, O, Em, S>(
      config as unknown as MachineConfig<C, Events, I, O, Em, S>,
      options,
    ) as RegisteredMachine<C, Events, I, O, Em, A, Names>
  }

  return {
    createMachine: createConfiguredMachine,
    extend<
      AddedActions extends Readonly<Record<string, unknown>> = {},
      AddedGuards extends Readonly<Record<string, unknown>> = {},
      AddedDelays extends Readonly<Record<string, unknown>> = {},
    >(
      implementations: SetupImplementations<
        C,
        Events,
        Em,
        AddedActions,
        AddedGuards,
        AddedDelays
      >,
    ) {
      for (const key of Object.keys(implementations)) {
        if (key !== "actions" && key !== "guards" && key !== "delays")
          throw new TypeError(
            `setup.extend.${key}: unsupported implementation field`,
          )
      }

      const extendedOptions = {
        ...options,
        actions: implementations.actions
          ? { ...options.actions, ...implementations.actions }
          : options.actions,
        guards: implementations.guards
          ? { ...options.guards, ...implementations.guards }
          : options.guards,
        delays: implementations.delays
          ? { ...options.delays, ...implementations.delays }
          : options.delays,
      } as SetupOptions<
        C,
        E,
        I,
        O,
        Em,
        A,
        Actions & AddedActions,
        Guards & AddedGuards,
        Delays & AddedDelays,
        M
      >

      return setup<
        C,
        E,
        I,
        O,
        Em,
        A,
        Actions & AddedActions,
        Guards & AddedGuards,
        Delays & AddedDelays,
        M
      >(extendedOptions)
    },
  }
}

type ContextPatch<T> = [T] extends [object]
  ? [
      Extract<
        T,
        | readonly unknown[]
        | ((...args: never[]) => unknown)
        | (abstract new (...args: never[]) => unknown)
        | PromiseLike<unknown>
      >,
    ] extends [never]
    ? T
    : never
  : never

// Preserve the actual update rather than widening it to every possible context
// assignment. Constant/null patches remain usable in a broader machine context.
/**
 * Creates an action that updates the context. Pass a function that returns the changed keys,
 * or an object whose values are constants or per-key functions. Context is deeply readonly:
 * return new values instead of mutating. The function runs synchronously and must be pure.
 *
 * @example
 * assign(({ context, event }) => ({ total: context.total + event.amount }))
 * assign({ attempts: ({ context }) => context.attempts + 1, error: null })
 */
export function assign<
  C,
  E extends EventObject,
  Update extends Partial<ReadonlyContext<C>> = Partial<ReadonlyContext<C>>,
>(
  assignment: (
    args: ActionArgs<C, E>,
  ) => Update & ContextPatch<NoInfer<Update>>,
): {
  readonly type: "relayweave.assign"
  readonly assignment: (args: ActionArgs<C, E>) => Update
}
/**
 * Object form of `assign`: each key is a constant or a function of `{ context, event }`.
 */
export function assign<
  C,
  E extends EventObject,
  const Update extends ContextAssignment<C, E> = ContextAssignment<C, E>,
>(
  assignment: Update & ContextPatch<NoInfer<Update>>,
): {
  readonly type: "relayweave.assign"
  readonly assignment: Update
}
export function assign<C, E extends EventObject>(
  assignment: AssignDescriptor<C, E>["assignment"],
): AssignDescriptor<C, E> {
  return { type: "relayweave.assign", assignment }
}

/**
 * Creates an action that sends an event to the machine itself. The event is handled after the
 * current step completes, before any event waiting in the queue. The event must be one of the
 * machine's declared events.
 *
 * @example
 * raise({ type: "VALIDATE" })
 * raise(({ context }) => ({ type: "RETRY", attempt: context.attempts }))
 */
export function raise<
  C,
  E extends EventObject,
  const Raised extends EventObject,
>(
  event: Raised | ((args: ActionArgs<C, E>) => Raised),
): RaiseAction<C, E, Raised> {
  return { type: "relayweave.raise", event }
}

/**
 * Creates an action that publishes an event to `actor.on(type, listener)` subscribers outside
 * the machine. The event must be one of the machine's `emitted` events. Emitting never changes
 * machine state.
 *
 * @example
 * emit({ type: "saved", id: "42" })
 */
export function emit<C, E extends EventObject, const Em extends EventObject>(
  event: Em | ((args: ActionArgs<C, E>) => Em),
): EmitAction<C, E, Em> {
  return { type: "relayweave.emit", event }
}

// A misspelled contract key fails the constraint and the error names it.
type UnknownContractKeys<T> = {
  readonly [
    K in Exclude<keyof T, keyof SetupTypes>
  ]: `'${K & string}' is not a contract key: use context, events, input, output or emitted`
}
// The contextual type of a service source (`src: fromPromise(...)`, `setup({ actors })`)
// asks for input `never`; such a service takes no input.
type ServiceInput<I> = [I] extends [never] ? void : I

/** Options shared by `fromPromise` and `fromCallback`. */
export interface ActorLogicOptions {
  /**
   * Declares the service read-only and idempotent. A checkpoint taken while it was running can
   * then be restored without `restore.restartInvocations` approval: restoring simply starts it
   * again with its recorded input. Leave unset for services that perform writes or other
   * side effects that must not run twice.
   */
  readonly restartSafe?: boolean
}

/**
 * Wraps an async function as a service. Invoke it with `invoke: { src, input, onDone, onError }`:
 * the resolved value reaches `onDone` as `event.output`, a rejection reaches `onError` as
 * `event.error`. `signal` aborts when the state that invoked it is left; honor it to cancel work.
 *
 * `Output` comes first, then `Input` (the same order as `fromCallback<Sent, Input>`). Both are
 * inferred from the function when you annotate or return them; give them explicitly when the
 * function ignores `input`. Inside `machine.provide({ actors })` they are inferred from the
 * service you replace, so a fake needs no annotations.
 *
 * @typeParam Output What the promise resolves to.
 * @typeParam Input What `invoke.input` must supply; `void` when the service takes none.
 * @param logic Receives `{ input, signal }`.
 * @param options `restartSafe` lets a checkpoint taken while it ran restart it without approval.
 * @example
 * const authenticate = fromPromise<Session, { email: string }>(async ({ input, signal }) =>
 *   api.login(input.email, { signal }),
 * )
 */
export function fromPromise<Output, Input = void>(
  logic: (args: {
    readonly input: Input
    readonly signal: AbortSignal
  }) => PromiseLike<Output> | Output,
  options?: ActorLogicOptions,
): ActorLogic<NoInfer<Output>, ServiceInput<Input>> & {
  readonly logicType: "promise"
} {
  return {
    logicType: "promise",
    ...(options?.restartSafe ? { restartSafe: true } : {}),
    run: (input, signal) => logic({ input: input as Input, signal }),
  }
}

/**
 * Wraps a subscription, timer or listener as a service that can send events back to the
 * machine. Return a cleanup function; it runs when the state that invoked the service is left.
 *
 * `Sent` (the events `sendBack` accepts) comes first, then `Input` (the same order as
 * `fromPromise<Output, Input>`). Declare every event the service sends in the machine's events.
 * Inside `machine.provide({ actors })` both are inferred from the service you replace.
 *
 * @typeParam Sent Events the service sends back. @typeParam Input What `invoke.input` must supply.
 * @param logic Receives `{ input, signal, sendBack, sendError }`.
 * @param options `restartSafe` lets a checkpoint taken while it ran restart it without approval.
 * @example
 * const ticker = fromCallback<{ type: "TICK" }, { every: number }>(({ input, sendBack }) => {
 *   const id = setInterval(() => sendBack({ type: "TICK" }), input.every)
 *
 *   return () => clearInterval(id)
 * })
 */
export function fromCallback<Sent extends EventObject = never, Input = void>(
  logic: (args: {
    readonly input: Input
    readonly signal: AbortSignal
    readonly sendBack: (event: Sent) => void
    readonly sendError: (error: unknown) => void
  }) => void | (() => void),
  options?: ActorLogicOptions,
): ActorLogic<void, ServiceInput<Input>, Sent> & {
  readonly logicType: "callback"
} {
  return {
    logicType: "callback",
    ...(options?.restartSafe ? { restartSafe: true } : {}),
    run: (
      input,
      signal,
      sendBack,
      sendError = (error) => {
        throw error
      },
    ) => logic({ input: input as Input, signal, sendBack, sendError }),
  }
}

// Parallel machines can visit many configurations; past this many the cache starts over
// rather than growing without bound.
const configurationLimit = 512

/** The shared view of the configuration made of the state ids `ids`. */
export function configuration(
  model: CompiledModel,
  ids: readonly string[],
): Configuration {
  const known = model.configurationsByIds.get(ids)

  if (known) return known
  const key = ids.join("\u0000")
  let found = model.configurations.get(key)

  if (!found) {
    if (model.configurations.size >= configurationLimit)
      model.configurations.clear()
    found = describeConfiguration(model, ids)
    model.configurations.set(key, found)
  }

  model.configurationsByIds.set(ids, found)
  model.configurationsByIds.set(found.ids, found)

  return found
}

function describeConfiguration(
  model: CompiledModel,
  ids: readonly string[],
): Configuration {
  const nodes = ids.map((id) => model.byId.get(id)).filter((node) => !!node)
  const nodeSet: ReadonlySet<CompiledNode> = new Set(nodes)
  const complete: CompiledNode[] = []

  for (let index = model.nodes.length - 1; index >= 0; index -= 1) {
    const node = model.nodes[index]!

    if (
      node !== model.root &&
      (node.type === "compound" || node.type === "parallel") &&
      completeIn(node, nodeSet)
    )
      complete.push(node)
  }

  const value = deepFreeze(stateValue(model.root, nodeSet))
  const tags: ReadonlySet<string> = new Set(nodes.flatMap((node) => node.tags))
  const withMeta = nodes.filter((node) => node.config.meta)

  return {
    ids: Object.freeze([...ids]),
    idSet: new Set(ids),
    nodes,
    nodeSet,
    complete,
    rootComplete: completeIn(model.root, nodeSet),
    value,
    tags,
    matches: (expected) => matches(value, expected),
    hasTag: (tag) => tags.has(tag),
    getMeta: () =>
      Object.fromEntries(withMeta.map((node) => [node.id, node.config.meta!])),
    plans: new Map(),
    outcomes: new Map(),
    recordings: new Map(),
  }
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true

  if (a.length !== b.length) return false

  for (let index = 0; index < a.length; index++)
    if (a[index] !== b[index]) return false

  return true
}

function sameHistory(
  a: RuntimeState["history"],
  b: RuntimeState["history"],
): boolean {
  if (a === b) return true
  const keys = Object.keys(a)

  if (keys.length !== Object.keys(b).length) return false

  return keys.every(
    (key) => Object.hasOwn(b, key) && sameList(a[key]!, b[key]!),
  )
}

/** Whether two states would produce snapshots with the same observable content. */
export function sameState(a: RuntimeState, b: RuntimeState): boolean {
  return (
    a === b ||
    (a.context === b.context &&
      a.status === b.status &&
      a.output === b.output &&
      a.error === b.error &&
      sameList(a.active, b.active) &&
      sameList(a.completed, b.completed) &&
      sameHistory(a.history, b.history))
  )
}

/**
 * Whether a macrostep exited or started a state that owns services or timers. Such a step
 * changes what a checkpoint holds even when the snapshot content does not, for example a
 * self-transition that restarts a service.
 */
export function changesResources(
  model: CompiledModel,
  effects: readonly ExecutionEffect[],
): boolean {
  return effects.some((effect) => {
    if (effect.type === "start") return true

    if (effect.type !== "exit") return false
    const node = model.byId.get(effect.nodeId)

    return !!node && (node.invocations.length > 0 || node.afters.length > 0)
  })
}

function completeIn(
  node: CompiledNode,
  active: ReadonlySet<CompiledNode>,
): boolean {
  if (!active.has(node)) return false

  if (node.type === "final") return true

  if (node.type === "compound")
    return node.children.some(
      (child) => child.type === "final" && active.has(child),
    )

  if (node.type === "parallel")
    return node.children
      .filter((child) => child.type !== "history")
      .every((child) => completeIn(child, active))

  return false
}

function stateValue(
  node: CompiledNode,
  active: ReadonlySet<CompiledNode>,
): unknown {
  const children = node.children.filter((child) => active.has(child))

  if (node.type === "compound") {
    const child = children[0]

    if (!child) return {}

    return child.type === "atomic" || child.type === "final"
      ? child.key
      : { [child.key]: stateValue(child, active) }
  }

  if (node.type === "parallel")
    return Object.fromEntries(
      children.map((child) => [child.key, stateValue(child, active)]),
    )

  return {}
}

function matches(actual: unknown, expected: unknown): boolean {
  if (typeof expected === "string") {
    const dot = expected.indexOf(".")

    if (dot >= 0)
      return (
        isRecord(actual) &&
        Object.hasOwn(actual, expected.slice(0, dot)) &&
        matches(actual[expected.slice(0, dot)], expected.slice(dot + 1))
      )

    return (
      actual === expected ||
      (isRecord(actual) && Object.hasOwn(actual, expected))
    )
  }

  return (
    isRecord(expected) &&
    isRecord(actual) &&
    Object.entries(expected).every(
      ([key, child]) =>
        Object.hasOwn(actual, key) &&
        ((isRecord(child) && Object.keys(child).length === 0) ||
          matches(actual[key], child)),
    )
  )
}

function immutableHistory(
  history: Readonly<Record<string, readonly string[]>>,
): Readonly<Record<string, readonly string[]>> {
  if (Object.isFrozen(history)) return history

  for (const states of Object.values(history))
    if (!Object.isFrozen(states)) Object.freeze(states)

  return Object.freeze(history)
}

/** Builds the immutable public snapshot for a runtime state (and remembers it for `transition`). */
export function makeSnapshot<C, E extends EventObject, O>(
  model: CompiledModel,
  state: RuntimeState,
): Snapshot<C, unknown, O, E> {
  const view = configuration(model, state.active)
  // Built field by field in the published order; conditional spreads allocated a temporary
  // object per snapshot.
  const published: Record<string, unknown> = {
    context: state.context,
    value: view.value,
    active: view.ids,
    history: immutableHistory(state.history),
    status: state.status,
  }

  if (state.output !== undefined) published.output = state.output

  if (state.error !== undefined) published.error = state.error
  published.tags = view.tags
  published.matches = view.matches
  published.hasTag = view.hasTag
  published.getMeta = view.getMeta
  published.can = (event: E) =>
    state.status === "active" &&
    select(model, state, event, false).some(
      (tr) => !tr.forbidden && (tr.targets.length > 0 || tr.actions.length > 0),
    )
  const result = Object.freeze(published) as unknown as Snapshot<
    C,
    unknown,
    O,
    E
  >

  model.snapshots.set(result, state)

  return result
}

function select(
  model: CompiledModel,
  state: RuntimeState,
  event: EventObject,
  eventless: boolean,
  effects?: ExecutionEffect[],
): CompiledTransition[] {
  const active = configuration(model, state.active).idSet
  let args: ActionArgs<unknown, EventObject> | undefined
  const visit = (node: CompiledNode): CompiledTransition[] => {
    let descendants: CompiledTransition[] | undefined

    for (const child of node.children) {
      if (!active.has(child.id)) continue
      const selected = visit(child)

      if (!selected.length) continue

      if (descendants) descendants.push(...selected)
      else descendants = selected
    }

    if (descendants) return descendants
    const exact = node.transitions.get(eventless ? "" : event.type)
    const wildcard =
      !eventless && event.type !== "*" ? node.transitions.get("*") : undefined

    for (let group = 0; group < 2; group++) {
      for (const tr of (group === 0 ? exact : wildcard) ?? noTransitions) {
        if (tr.forbidden) return [tr]
        let enabled = true

        if (tr.guard !== undefined) {
          const guard =
            typeof tr.guard === "string"
              ? model.implementations.guards?.[tr.guard]
              : tr.guard

          if (!guard)
            fail(
              `${tr.path}.guard`,
              `missing guard implementation ${String(tr.guard)}`,
            )

          try {
            enabled = guard((args ??= { context: state.context, event }))
          } catch (error) {
            throw explainFrozenContext(error, `${tr.path}.guard`)
          }

          assertSynchronous(enabled, `${tr.path}.guard`)

          if (typeof enabled !== "boolean")
            fail(`${tr.path}.guard`, "guard must return a synchronous boolean")
          effects?.push({
            type: "guard",
            nodeId: node.id,
            transitionId: tr.id,
            guard:
              typeof tr.guard === "string"
                ? tr.guard
                : tr.guard.name || "inline",
            result: enabled,
            event,
          })
        }

        if (enabled) return [tr]
      }
    }

    return noTransitions
  }

  return visit(model.root)
}

type History = RuntimeState["history"]

/** History entries a cached result consulted, as `[history state id, recorded ids]`. */
type HistoryReads = (readonly [string, readonly string[] | undefined])[]

function recordedIn(
  history: History,
  id: string,
): readonly string[] | undefined {
  const saved = history[id]

  return saved?.length ? saved : undefined
}

/** Whether every history entry a cached result consulted still records the same states. */
function stillRecorded(reads: HistoryReads, history: History): boolean {
  for (const [id, saved] of reads) {
    const current = recordedIn(history, id)

    if (current !== saved && (!current || !saved || !sameList(current, saved)))
      return false
  }

  return true
}

function resolvedTargets(
  model: CompiledModel,
  node: CompiledNode,
  history: History,
  reads?: HistoryReads,
  seen?: Set<CompiledNode>,
): CompiledNode[] {
  if (node.type !== "history") return [node]
  seen ??= new Set()

  if (seen.has(node)) fail(`${node.path}.target`, "history default cycle")
  seen.add(node)
  const parent = node.parent!
  const saved = recordedIn(history, node.id)

  reads?.push([node.id, saved])

  if (saved)
    return saved.map((id) => {
      const current = model.byId.get(id)

      if (!current || !inside(current, parent))
        fail(`${node.path}.history`, `unknown recorded state ${id}`)

      return current
    })
  const fallback = node.historyTarget ?? parent.initial

  if (!fallback)
    fail(
      `${node.path}.target`,
      "history needs an explicit default or parent initial",
    )

  return resolvedTargets(model, fallback, history, reads, seen)
}

function domain(
  tr: CompiledTransition,
  targets: readonly CompiledNode[],
): CompiledNode | undefined {
  if (!tr.reenter && targets.every((node) => inside(node, tr.source)))
    return tr.source

  for (let current = tr.source.parent; current; current = current.parent)
    if (
      current.type !== "parallel" &&
      targets.every((node) => inside(node, current!))
    )
      return current

  return undefined
}

function exits(
  tr: CompiledTransition,
  targets: readonly CompiledNode[],
  active: readonly CompiledNode[],
): Set<CompiledNode> {
  if (targets.length === 0) return new Set()
  const boundary = domain(tr, targets)

  return new Set(
    active.filter(
      (node) => !boundary || (node !== boundary && inside(node, boundary)),
    ),
  )
}

function applyActions(
  model: CompiledModel,
  context: unknown,
  actionValues: readonly ActionRef<unknown, EventObject>[],
  path: string,
  event: EventObject,
  effects: ExecutionEffect[],
  internal: EventObject[],
  trace: boolean,
): unknown {
  let current = context

  for (const action of actionValues) {
    const implementation =
      typeof action === "string"
        ? model.implementations.actions?.[action]
        : action

    if (!implementation)
      fail(path, `missing action implementation ${String(action)}`)

    if (typeof implementation === "function") {
      effects.push({
        type: "action",
        name:
          typeof action === "string" ? action : implementation.name || "inline",
        path,
        implementation,
        context: current,
        event,
      })
      continue
    }

    if (implementation.type === "relayweave.assign") {
      const assignment = implementation.assignment
      const args = { context: current, event }
      let patch: unknown

      try {
        patch =
          typeof assignment === "function"
            ? assignment(args)
            : Object.fromEntries(
                Object.entries(assignment).map(([key, reducer]) => [
                  key,
                  typeof reducer === "function" ? reducer(args) : reducer,
                ]),
              )
      } catch (error) {
        throw explainFrozenContext(error, path)
      }

      assertSynchronous(patch, path)

      if (!isRecord(patch))
        fail(path, "assignment must return a context object")
      current = freezeSpread({
        ...(isRecord(current) ? current : {}),
        ...patch,
      })
    } else {
      const produced =
        typeof implementation.event === "function"
          ? implementation.event({ context: current, event })
          : implementation.event

      if (!isEvent(produced)) fail(path, "expected object event")

      if (implementation.type === "relayweave.raise") internal.push(produced)

      if (implementation.type !== "relayweave.raise" || trace)
        effects.push({
          type: implementation.type === "relayweave.raise" ? "raise" : "emit",
          event: produced,
        })
    }
  }

  return current
}

function addPath(node: CompiledNode, active: Set<CompiledNode>): void {
  for (
    let current: CompiledNode | undefined = node;
    current;
    current = current.parent
  )
    active.add(current)
}

function fillConfiguration(
  model: CompiledModel,
  history: History,
  active: Set<CompiledNode>,
  reads?: HistoryReads,
): void {
  let visits = 0
  const fill = (node: CompiledNode): void => {
    if (++visits > model.nodes.length * 4 + 8)
      fail(`${node.path}.initial`, "initial/history configuration cycle")

    if (node.type === "parallel") {
      for (const child of node.children.filter(
        (item) => item.type !== "history",
      )) {
        active.add(child)
        fill(child)
      }
    } else if (node.type === "compound") {
      let children = node.children.filter((child) => active.has(child))

      if (children.length > 1)
        fail(
          `${node.path}.configuration`,
          "compound state cannot have multiple active children",
        )

      if (children.length === 0) {
        if (!node.initial) fail(`${node.path}.initial`, "missing initial child")

        for (const initial of resolvedTargets(
          model,
          node.initial,
          history,
          reads,
        ))
          addPath(initial, active)
        children = node.children.filter((child) => active.has(child))
      }

      for (const child of children) fill(child)
    }
  }

  active.add(model.root)
  fill(model.root)
}

function completion(
  model: CompiledModel,
  state: RuntimeState,
  event: EventObject,
  internal: EventObject[],
): RuntimeState {
  const view = configuration(model, state.active)

  // Most steps complete nothing and had nothing completed: keep the state as it is.
  if (
    state.completed.length === 0 &&
    view.complete.length === 0 &&
    !view.rootComplete
  )
    return state
  const active = view.nodeSet
  const completed = new Set(
    state.completed.filter((id) => {
      const node = model.byId.get(id)

      return node !== undefined && completeIn(node, active)
    }),
  )

  for (const node of view.complete) {
    if (completed.has(node.id)) continue
    completed.add(node.id)
    const final = node.children.find(
      (child) => child.type === "final" && active.has(child),
    )
    const outputValue = final?.config.output
    const output =
      typeof outputValue === "function"
        ? outputValue({ context: state.context, event })
        : outputValue

    const doneEvent: DoneStateEvent<unknown> = {
      type: `relayweave.done.state.${node.id}`,
      output,
    }

    internal.push(doneEvent)
  }

  if (view.rootComplete) {
    const outputValue = model.root.config.output
    const output =
      typeof outputValue === "function"
        ? outputValue({ context: state.context, event })
        : outputValue

    return { ...state, completed: [...completed], status: "done", output }
  }

  return { ...state, completed: [...completed] }
}

function step(
  model: CompiledModel,
  previous: RuntimeState,
  event: EventObject,
  eventless: boolean,
  effects: ExecutionEffect[],
  internal: EventObject[],
  trace: boolean,
): { state: RuntimeState; taken: boolean } {
  const candidates = select(
    model,
    previous,
    event,
    eventless,
    trace ? effects : undefined,
  )
  const before = configuration(model, previous.active)
  const selected: { tr: CompiledTransition; plan: TransitionPlan }[] = []

  for (const tr of candidates) {
    if (tr.forbidden) {
      if (trace)
        effects.push({
          type: "forbidden",
          nodeId: tr.source.id,
          transitionId: tr.id,
          event,
        })
      continue
    }

    const plan = transitionPlan(model, before, tr, previous.history)
    const exitSet = plan.exits
    const superseded: number[] = []
    let winner: CompiledTransition | undefined

    for (let index = selected.length - 1; index >= 0; index--) {
      const old = selected[index]!

      if (![...exitSet].some((node) => old.plan.exits.has(node))) continue

      if (inside(tr.source, old.tr.source) && tr.source !== old.tr.source)
        superseded.push(index)
      else {
        winner = old.tr
        break
      }
    }

    if (winner) {
      if (trace)
        effects.push({
          type: "transition-conflict",
          nodeId: tr.source.id,
          transitionId: tr.id,
          event,
          detail: { winner: winner.id, reason: "overlapping exit sets" },
        })
      continue
    }

    for (const index of superseded) {
      const old = selected[index]!

      if (trace)
        effects.push({
          type: "transition-conflict",
          nodeId: old.tr.source.id,
          transitionId: old.tr.id,
          event,
          detail: { winner: tr.id, reason: "overlapping exit sets" },
        })
      selected.splice(index, 1)
    }

    selected.push({ tr, plan })
  }

  if (selected.length === 0) {
    if (trace && !eventless)
      effects.push({
        type: "no-transition",
        event,
        detail: {
          reason: candidates.some((tr) => tr.forbidden)
            ? "forbidden"
            : "no enabled handler",
        },
      })

    return { state: previous, taken: false }
  }

  const outcome = structure(before, selected)
  let context = previous.context
  let history = previous.history

  for (const owner of outcome.historyOwners) {
    for (const historyNode of owner.children) {
      if (historyNode.type !== "history") continue
      const recorded = recording(before, owner, historyNode)
      const saved = history[historyNode.id]

      if (saved === undefined || !sameList(saved, recorded))
        history = immutableHistory({ ...history, [historyNode.id]: recorded })
    }
  }

  for (const node of outcome.exited) {
    if (trace || node.invocations.length || node.afters.length)
      effects.push({ type: "exit", nodeId: node.id, event })
    context = applyActions(
      model,
      context,
      node.exit,
      `${node.path}.exit`,
      event,
      effects,
      internal,
      trace,
    )
  }

  for (const tr of outcome.ordered) {
    if (trace)
      effects.push({
        type: "transition",
        nodeId: tr.source.id,
        transitionId: tr.id,
        event,
      })
    context = applyActions(
      model,
      context,
      tr.actions,
      `${tr.path}.actions`,
      event,
      effects,
      internal,
      trace,
    )
  }

  const after = enteredConfiguration(model, before, outcome, history)

  for (const node of after.entered) {
    if (trace) effects.push({ type: "entry", nodeId: node.id, event })
    context = applyActions(
      model,
      context,
      node.entry,
      `${node.path}.entry`,
      event,
      effects,
      internal,
      trace,
    )

    if (node.invocations.length || node.afters.length)
      effects.push({ type: "start", nodeId: node.id, context, event })
  }

  const next: RuntimeState = {
    context,
    history,
    active: after.configuration.ids,
    completed:
      previous.completed.length === 0
        ? previous.completed
        : previous.completed.filter((id) => !outcome.exitedIds.has(id)),
    status: "active",
  }

  return { state: completion(model, next, event, internal), taken: true }
}

/** Where one transition goes from a configuration: resolved targets and exited states. */
interface TransitionPlan {
  readonly targets: readonly CompiledNode[]
  readonly exits: ReadonlySet<CompiledNode>
  /** History consulted to resolve history targets. */
  readonly reads: HistoryReads
}

/** The configuration a step reaches and the states it enters. */
interface Entered {
  readonly configuration: Configuration
  /** Entered states in document order. */
  readonly entered: readonly CompiledNode[]
  /** History consulted to enter history targets and fill default children. */
  readonly reads: HistoryReads
}

/** Everything structural about taking a set of transitions from one configuration. */
interface Outcome {
  /** Exited states, last in document order first. */
  readonly exited: readonly CompiledNode[]
  readonly exitedIds: ReadonlySet<string>
  readonly exitSet: ReadonlySet<CompiledNode>
  /** Exited states that own history states, in document order. */
  readonly historyOwners: readonly CompiledNode[]
  /** Selected transitions in document order of their source states. */
  readonly ordered: readonly CompiledTransition[]
  /** The plans this outcome was built from, in selection order. */
  readonly plans: readonly TransitionPlan[]
  /** Where the step landed last time; reused while the history it consulted is unchanged. */
  after?: Entered
}

// Targets, exits and the entered configuration depend only on the current configuration,
// the transitions taken and the history entries they consulted, so they are computed once
// and reused until one of those history entries records different states.
function transitionPlan(
  model: CompiledModel,
  before: Configuration,
  tr: CompiledTransition,
  history: History,
): TransitionPlan {
  const known = before.plans.get(tr)

  if (known && stillRecorded(known.reads, history)) return known
  const reads: HistoryReads = []
  const targets = tr.targets.flatMap((node) =>
    resolvedTargets(model, node, history, reads),
  )
  const plan = { targets, exits: exits(tr, targets, before.nodes), reads }

  before.plans.set(tr, plan)

  return plan
}

function structure(
  before: Configuration,
  selected: readonly { tr: CompiledTransition; plan: TransitionPlan }[],
): Outcome {
  const key =
    selected.length === 1
      ? selected[0]!.tr
      : selected.map((item) => item.tr.id).join("\u0000")
  const known = before.outcomes.get(key)

  // Plans are reused by identity while still valid, so the same plans mean the same outcome.
  if (
    known &&
    known.plans.length === selected.length &&
    known.plans.every((plan, index) => plan === selected[index]!.plan)
  )
    return known
  const exitSet = new Set(selected.flatMap((item) => [...item.plan.exits]))
  // The core targets ES2022, so sorts happen in place on fresh arrays.
  const exited = [...exitSet]
  const historyOwners = exited.filter((node) =>
    node.children.some((child) => child.type === "history"),
  )
  const ordered = selected.map((item) => item.tr)

  exited.sort((a, b) => b.index - a.index)
  historyOwners.sort((a, b) => a.index - b.index)
  ordered.sort((a, b) => a.source.index - b.source.index)
  const outcome: Outcome = {
    exited,
    exitedIds: new Set(exited.map((node) => node.id)),
    exitSet,
    historyOwners,
    ordered,
    plans: selected.map((item) => item.plan),
  }

  before.outcomes.set(key, outcome)

  return outcome
}

/** What a history state records when its owner is exited from `before`, frozen and shared. */
function recording(
  before: Configuration,
  owner: CompiledNode,
  historyNode: CompiledNode,
): readonly string[] {
  const known = before.recordings.get(historyNode)

  if (known) return known
  const descendants = before.nodes.filter(
    (node) => node !== owner && inside(node, owner),
  )
  const recorded = Object.freeze(
    (historyNode.config.history === "deep"
      ? descendants.filter(
          (node) => !node.children.some((child) => before.nodeSet.has(child)),
        )
      : descendants.filter((node) => node.parent === owner)
    ).map((node) => node.id),
  )

  before.recordings.set(historyNode, recorded)

  return recorded
}

function enteredConfiguration(
  model: CompiledModel,
  before: Configuration,
  outcome: Outcome,
  history: History,
): Entered {
  const known = outcome.after

  if (known && stillRecorded(known.reads, history)) return known
  const active = new Set(
    before.nodes.filter((node) => !outcome.exitSet.has(node)),
  )
  const retained = new Set(active)
  const reads: HistoryReads = []

  for (const plan of outcome.plans)
    for (const node of plan.targets) addPath(node, active)
  fillConfiguration(model, history, active, reads)
  const ordered = [...active]

  ordered.sort((a, b) => a.index - b.index)
  const after: Entered = {
    configuration: configuration(
      model,
      ordered.map((node) => node.id),
    ),
    entered: ordered.filter((node) => !retained.has(node)),
    reads,
  }

  outcome.after = after

  return after
}

function settle(
  model: CompiledModel,
  initial: RuntimeState,
  causal: EventObject,
  effects: ExecutionEffect[],
  internal: EventObject[],
  trace: boolean,
): EnginePlan {
  let state = initial
  let event = causal
  let count = 0

  while (state.status === "active") {
    if (++count > 1000)
      throw new Error(
        `${model.id}: nonsettling macrostep for ${event.type}; active=${state.active.join(",")}; exceeded 1000 internal/eventless steps`,
      )
    const always = step(model, state, event, true, effects, internal, trace)

    if (always.taken) {
      state = always.state
      continue
    }

    const raised = internal.shift()

    if (!raised) break
    event = raised
    state = step(model, state, event, false, effects, internal, trace).state
  }

  return { state, effects }
}

/** Plans the initial macrostep: initial context, entry actions and eventless transitions. */
export function initialPlan(
  model: CompiledModel,
  input: unknown,
  trace = false,
): EnginePlan {
  const root = model.root.config as MachineConfig<
    unknown,
    EventObject,
    unknown,
    unknown,
    EventObject
  >
  let context: unknown

  if (typeof root.context === "function") context = root.context({ input })
  else {
    try {
      context = structuredClone(root.context ?? {})
    } catch {
      fail(
        "machine.context",
        "non-cloneable static context; use an input/context factory",
      )
    }
  }

  context = deepFreeze(context)

  const event = { type: "relayweave.init", input }
  const base: RuntimeState = {
    context,
    active: [],
    history: {},
    completed: [],
    status: "active",
  }
  const active = new Set<CompiledNode>()
  const effects: ExecutionEffect[] = []
  const internal: EventObject[] = []

  fillConfiguration(model, base.history, active)

  const orderedActive = [...active]

  orderedActive.sort((a, b) => a.index - b.index)

  for (const node of orderedActive) {
    if (trace) effects.push({ type: "entry", nodeId: node.id, event })
    context = applyActions(
      model,
      context,
      node.entry,
      `${node.path}.entry`,
      event,
      effects,
      internal,
      trace,
    )

    if (node.invocations.length || node.afters.length)
      effects.push({ type: "start", nodeId: node.id, context, event })
  }

  const state = completion(
    model,
    {
      ...base,
      context,
      active: configuration(
        model,
        orderedActive.map((node) => node.id),
      ).ids,
    },
    event,
    internal,
  )

  return settle(model, state, event, effects, internal, trace)
}

/** Plans the macrostep that handles one event, including raised and eventless transitions. */
export function nextPlan(
  model: CompiledModel,
  previous: RuntimeState,
  event: EventObject,
  trace = false,
): EnginePlan {
  if (!isEvent(event))
    fail("event", "expected object with nonempty string type")

  if (previous.status !== "active") return { state: previous, effects: [] }
  const effects: ExecutionEffect[] = []
  const internal: EventObject[] = []
  const initial = step(model, previous, event, false, effects, internal, trace)

  return settle(model, initial.state, event, effects, internal, trace)
}

/**
 * Computes the initial snapshot of a machine and the effects an actor would execute, without
 * running anything: no actions, services or timers start. Pass `input` when the machine declares
 * an input type.
 *
 * @returns `[snapshot, effects]`, where `effects` describes the planned entry actions, emitted
 * events and started services/timers.
 */
export function initialTransition<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  P extends string = string,
  V = unknown,
>(
  machine: Machine<C, E, I, O, Em, P, V>,
  ...input: undefined extends I ? [input?: NoInfer<I>] : [input: NoInfer<I>]
): TransitionResult<C, O, E, P, V>
export function initialTransition<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  P extends string = string,
  V = unknown,
>(
  machine: Machine<C, E, I, O, Em, P, V>,
  input?: I,
): TransitionResult<C, O, E, P, V> {
  const model = getModel(machine)
  const plan = initialPlan(model, input)

  return [
    makeSnapshot<C, E, O>(model, plan.state) as Snapshot<C, V, O, E, P>,
    plan.effects as readonly Effect[],
  ]
}

/**
 * Pure transition function: computes the snapshot reached by handling `event` in `snapshot`
 * and the effects a running actor would execute. Nothing is executed and the inputs are never
 * modified. Guards and `assign` actions run (they are synchronous and pure); other actions,
 * services and timers are only described in the returned effects.
 *
 * `snapshot` must come from this machine's `initialTransition`/`transition` or from an actor.
 *
 * @returns `[nextSnapshot, effects]`.
 */
export function transition<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  P extends string = string,
  V = unknown,
>(
  machine: Machine<C, E, I, O, Em, P, V>,
  snapshot: Snapshot<
    NoInfer<C>,
    NoInfer<V>,
    NoInfer<O>,
    NoInfer<E>,
    NoInfer<P>
  >,
  event: NoInfer<E>,
): TransitionResult<C, O, E, P, V> {
  const model = getModel(machine)
  const state = model.snapshots.get(snapshot)

  if (!state)
    fail(
      "snapshot",
      "expected a snapshot produced by this machine; restore execution through restoreActor",
    )
  const plan = nextPlan(model, state, event)
  // Nothing observable changed: hand back the same snapshot, as a running actor does.
  const next =
    sameState(plan.state, state) && !changesResources(model, plan.effects)
      ? snapshot
      : makeSnapshot<C, E, O>(model, plan.state)

  return [next as Snapshot<C, V, O, E, P>, plan.effects as readonly Effect[]]
}
