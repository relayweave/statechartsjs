import { getModel } from "./engine.js"
import type { CompiledModel, CompiledNode, RuntimeState } from "./engine.js"
import type {
  ActorSource,
  JsonValue,
  PersistedInvocation,
  PersistedSnapshot,
  PersistedTimer,
  ReadonlyContext,
  RestoreOptions,
} from "./types.js"
import { deepFreeze } from "./freeze.js"
import { jsonValue } from "./json.js"
import { assertSynchronous, isRecord } from "./validation.js"

export interface PreparedInvocation {
  readonly persisted: PersistedInvocation
  readonly child?: PreparedResume
}
export interface PreparedResume {
  readonly state: RuntimeState
  readonly invocations: readonly PreparedInvocation[]
  readonly timers: readonly PersistedTimer[]
}
const identities = new WeakMap<CompiledModel, PersistedSnapshot["machine"]>()

function invalid(path: string, message: string): never {
  throw new TypeError(`${path}: ${message}`)
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) invalid(path, "expected object")

  return value
}

function fields(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
): void {
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) invalid(`${path}.${key}`, "unsupported field")
}

function strings(value: unknown, path: string): string[] {
  if (
    !Array.isArray(value) ||
    value.some((item) => typeof item !== "string" || !item)
  )
    invalid(path, "expected nonempty state identifiers")
  const result = value as string[]

  if (new Set(result).size !== result.length)
    invalid(path, "duplicate identifiers")

  return result
}

function inside(node: CompiledNode, ancestor: CompiledNode): boolean {
  let current: CompiledNode | undefined = node

  while (current) {
    if (current === ancestor) return true
    current = current.parent
  }

  return false
}

function complete(node: CompiledNode, active: ReadonlySet<string>): boolean {
  if (!active.has(node.id)) return false

  if (node.type === "final") return true
  const children = node.children.filter((child) => child.type !== "history")

  if (node.type === "parallel")
    return (
      children.length > 0 && children.every((child) => complete(child, active))
    )

  return (
    node.type === "compound" &&
    children.some((child) => child.type === "final" && active.has(child.id))
  )
}

function configuration(
  root: CompiledNode,
  active: ReadonlySet<string>,
  path: string,
): void {
  if (!active.has(root.id)) invalid(path, `missing active ancestor ${root.id}`)
  const children = root.children.filter((child) => child.type !== "history")
  const selected = children.filter((child) => active.has(child.id))

  if (root.type === "compound" && selected.length !== 1)
    invalid(path, `${root.id} requires exactly one active child`)

  if (root.type === "parallel" && selected.length !== children.length)
    invalid(path, `${root.id} requires every parallel region`)

  for (const child of selected) configuration(child, active, path)
}

/** Computed only on persistence use. App version covers implementation/closure changes. */
export function machineIdentity(
  model: CompiledModel,
): PersistedSnapshot["machine"] {
  const cached = identities.get(model)

  if (cached) return cached

  if (!model.version)
    invalid(
      "machine.version",
      "execution persistence requires an explicit machine version",
    )
  const definition = JSON.stringify({
    nodes: model.graph.nodes.map(({ meta: _meta, ...node }) => node),
    edges: model.graph.edges,
  })
  const identity = Object.freeze({
    id: model.id,
    version: model.version,
    definition,
  })

  identities.set(model, identity)

  return identity
}

export function invocationSource(
  model: CompiledModel,
  ownerId: string,
  id: string,
): { source: ActorSource; src: string } {
  const invocation = model.byId
    .get(ownerId)
    ?.invocations.find((item) => item.id === id)

  if (!invocation)
    invalid(`snapshot.invocations.${id}`, "unknown invocation on owner")
  const source =
    typeof invocation.src === "string"
      ? model.implementations.actors?.[invocation.src]
      : invocation.src

  if (!source)
    invalid(
      `snapshot.invocations.${id}.src`,
      "missing invocation implementation",
    )
  const src =
    typeof invocation.src === "string"
      ? invocation.src
      : "logicType" in source
        ? source.logicType
        : source.id

  return { source, src }
}

function failureValue(error: unknown): JsonValue {
  if (error instanceof Error)
    return { kind: "exception", name: error.name, message: error.message }

  if (error === undefined) return { kind: "undefined" }

  return {
    kind: "value",
    value: jsonValue(error, "snapshot.state.error.value"),
  }
}

function restoreFailure(raw: unknown): unknown {
  const error = record(raw, "snapshot.state.error")

  if (error.kind === "undefined") {
    fields(error, ["kind"], "snapshot.state.error")

    return undefined
  }

  if (error.kind === "value") {
    fields(error, ["kind", "value"], "snapshot.state.error")

    if (!Object.hasOwn(error, "value"))
      invalid("snapshot.state.error.value", "missing thrown value")

    return error.value
  }

  if (
    error.kind === "exception" &&
    typeof error.name === "string" &&
    typeof error.message === "string"
  ) {
    fields(error, ["kind", "name", "message"], "snapshot.state.error")
    const restored = new Error(error.message)

    restored.name = error.name

    return restored
  }

  return invalid("snapshot.state.error", "invalid serialized failure")
}

export function persistState(
  model: CompiledModel,
  state: RuntimeState,
  invocations: readonly PersistedInvocation[],
  timers: readonly PersistedTimer[],
): PersistedSnapshot {
  return {
    version: 1,
    machine: machineIdentity(model),
    state: {
      context: jsonValue(state.context, "snapshot.state.context"),
      active: [...state.active],
      history: Object.fromEntries(
        Object.entries(state.history).map(([id, history]) => [
          id,
          [...history],
        ]),
      ),
      completed: [...state.completed],
      status: state.status,
      ...(state.output === undefined
        ? {}
        : { output: jsonValue(state.output, "snapshot.state.output") }),
      ...(state.status !== "error" ? {} : { error: failureValue(state.error) }),
    },
    invocations,
    timers,
  }
}

export function prepareResume<C>(
  model: CompiledModel,
  input: unknown,
  restore: RestoreOptions<C>,
  path: readonly string[] = [],
  nested = false,
  rootContext?: ReadonlyContext<C>,
): PreparedResume {
  const snapshot = record(jsonValue(input, "snapshot"), "snapshot")

  fields(
    snapshot,
    ["version", "machine", "state", "invocations", "timers"],
    "snapshot",
  )

  if (snapshot.version !== 1)
    invalid("snapshot.version", "expected execution checkpoint version 1")
  const identity = record(snapshot.machine, "snapshot.machine")

  fields(identity, ["id", "version", "definition"], "snapshot.machine")
  const expected = machineIdentity(model)

  if (
    identity.id !== expected.id ||
    identity.version !== expected.version ||
    identity.definition !== expected.definition
  )
    invalid(
      "snapshot.machine",
      "machine id/version/definition mismatch; migrate explicitly before restore",
    )

  if (!isRecord(restore) || typeof restore.context !== "function")
    invalid("restore.context", "expected an application context decoder")

  if (
    restore.restartInvocations !== undefined &&
    typeof restore.restartInvocations !== "function"
  )
    invalid("restore.restartInvocations", "expected an explicit restart policy")

  if (nested && typeof restore.childContext !== "function")
    invalid(
      "restore.childContext",
      `child machine ${JSON.stringify(path)} requires an application context decoder`,
    )
  const raw = record(snapshot.state, "snapshot.state")

  fields(
    raw,
    ["context", "active", "history", "completed", "status", "output", "error"],
    "snapshot.state",
  )

  if (!Object.hasOwn(raw, "context"))
    invalid("snapshot.state.context", "missing context")
  const active = strings(raw.active, "snapshot.state.active")
  const activeSet = new Set(active)

  for (const id of active) {
    const node = model.byId.get(id)

    if (!node || node.type === "history")
      invalid("snapshot.state.active", `unknown/executable pseudostate ${id}`)

    if (node.parent && !activeSet.has(node.parent.id))
      invalid("snapshot.state.active", `missing parent of ${id}`)
  }

  configuration(model.root, activeSet, "snapshot.state.active")
  const ordered = model.nodes
    .filter((node) => activeSet.has(node.id))
    .map((node) => node.id)

  if (ordered.some((id, index) => active[index] !== id))
    invalid(
      "snapshot.state.active",
      "configuration must be in definition order",
    )
  const historyRaw = record(raw.history, "snapshot.state.history")
  const history = Object.fromEntries(
    Object.entries(historyRaw).map(([id, value]) => {
      const node = model.byId.get(id)

      if (!node?.parent || node.type !== "history")
        invalid(`snapshot.state.history.${id}`, "unknown history pseudostate")
      const remembered = strings(value, `snapshot.state.history.${id}`)

      if (!remembered.length)
        invalid(
          `snapshot.state.history.${id}`,
          "history requires remembered descendants",
        )
      const rememberedSet = new Set([node.parent.id])

      for (const target of remembered) {
        const child = model.byId.get(target)

        if (
          !child ||
          child === node.parent ||
          child.type === "history" ||
          !inside(child, node.parent)
        )
          invalid(
            `snapshot.state.history.${id}`,
            "history target outside parent",
          )

        if (node.config.history !== "deep" && child.parent !== node.parent)
          invalid(
            `snapshot.state.history.${id}`,
            "shallow history requires direct children",
          )

        if (
          node.config.history === "deep" &&
          child.children.some((item) => item.type !== "history")
        )
          invalid(
            `snapshot.state.history.${id}`,
            "deep history requires leaf descendants",
          )
        let ancestor: CompiledNode | undefined = child

        while (ancestor && ancestor !== node.parent) {
          rememberedSet.add(ancestor.id)
          ancestor = ancestor.parent
        }
      }

      if (node.config.history === "deep")
        configuration(
          node.parent,
          rememberedSet,
          `snapshot.state.history.${id}`,
        )
      else {
        const real = node.parent.children.filter(
          (child) => child.type !== "history",
        )

        if (
          (node.parent.type === "compound" && remembered.length !== 1) ||
          (node.parent.type === "parallel" &&
            (remembered.length !== real.length ||
              real.some((child) => !remembered.includes(child.id))))
        )
          invalid(`snapshot.state.history.${id}`, "incomplete shallow history")
      }

      return [id, remembered]
    }),
  )
  const completed = strings(raw.completed, "snapshot.state.completed")
  const expectedCompleted = model.nodes
    .filter(
      (node) =>
        node !== model.root &&
        (node.type === "compound" || node.type === "parallel") &&
        complete(node, activeSet),
    )
    .map((node) => node.id)

  if (
    completed.length !== expectedCompleted.length ||
    completed.some((id) => !expectedCompleted.includes(id))
  )
    invalid(
      "snapshot.state.completed",
      "completion set disagrees with active configuration",
    )
  const status = raw.status

  if (
    status !== "active" &&
    status !== "done" &&
    status !== "stopped" &&
    status !== "error"
  )
    invalid("snapshot.state.status", "unknown actor status")

  if (
    (status === "done" && !complete(model.root, activeSet)) ||
    (status === "active" && complete(model.root, activeSet))
  )
    invalid(
      "snapshot.state.status",
      "status disagrees with final configuration",
    )

  if (status !== "error" && Object.hasOwn(raw, "error"))
    invalid("snapshot.state.error", "only failed checkpoints carry errors")

  if (status === "error" && !Object.hasOwn(raw, "error"))
    invalid("snapshot.state.error", "failed checkpoint requires failure data")

  if (status === "active" && Object.hasOwn(raw, "output"))
    invalid(
      "snapshot.state.output",
      "active checkpoints cannot carry final output",
    )

  if (!Array.isArray(snapshot.invocations) || !Array.isArray(snapshot.timers))
    invalid("snapshot", "expected invocation and timer arrays")

  if (
    status !== "active" &&
    (snapshot.invocations.length || snapshot.timers.length)
  )
    invalid("snapshot", "terminal checkpoints cannot own live resources")
  const context = nested
    ? restore.childContext!(raw.context, { path, machineId: model.id })
    : restore.context(raw.context)

  assertSynchronous(
    context,
    nested ? "restore.childContext" : "restore.context",
  )
  const invocationIds = new Set<string>()
  // A nested decoder changes the child's context, never the policy's root type.
  const policyContext = (nested ? rootContext : context) as ReadonlyContext<C>
  const invocations: PreparedInvocation[] = snapshot.invocations.map(
    (value: unknown, index: number) => {
      const at = `snapshot.invocations[${index}]`
      const invocation = record(value, at)

      fields(
        invocation,
        ["id", "ownerId", "src", "logicType", "input", "snapshot"],
        at,
      )

      if (
        typeof invocation.id !== "string" ||
        invocationIds.has(invocation.id) ||
        typeof invocation.ownerId !== "string" ||
        !activeSet.has(invocation.ownerId)
      )
        invalid(at, "expected unique invocation on an active owner")
      invocationIds.add(invocation.id)
      const { source, src } = invocationSource(
        model,
        invocation.ownerId,
        invocation.id,
      )

      if (src !== invocation.src)
        invalid(`${at}.src`, "invocation source changed")
      const nextPath = [...path, invocation.id]
      const persisted: PersistedInvocation = {
        id: invocation.id,
        ownerId: invocation.ownerId,
        src,
        logicType: "logicType" in source ? source.logicType : "machine",
        ...(Object.hasOwn(invocation, "input")
          ? { input: invocation.input as JsonValue }
          : {}),
      }

      if (persisted.logicType !== invocation.logicType)
        invalid(`${at}.logicType`, "invocation logic kind changed")

      if (!("logicType" in source)) {
        if (!Object.hasOwn(invocation, "snapshot"))
          invalid(`${at}.snapshot`, "missing invoked child checkpoint")
        const child = prepareResume(
          getModel(source),
          invocation.snapshot,
          restore,
          nextPath,
          true,
          policyContext,
        )

        if (child.state.status !== "active")
          invalid(`${at}.snapshot`, "pending child invocation must be active")

        return {
          persisted: {
            ...persisted,
            snapshot: invocation.snapshot as unknown as PersistedSnapshot,
          },
          child,
        }
      }

      if (Object.hasOwn(invocation, "snapshot"))
        invalid(
          `${at}.snapshot`,
          "external service cannot carry child machine state",
        )

      if (
        source.restartSafe !== true &&
        restore.restartInvocations?.(
          {
            path: nextPath,
            id: persisted.id,
            src,
            logicType: source.logicType,
            ...(persisted.input === undefined
              ? {}
              : { input: persisted.input }),
          },
          policyContext,
        ) !== true
      )
        invalid(
          at,
          `pending ${source.logicType} ${JSON.stringify(nextPath)} (src ${JSON.stringify(src)}) requires explicit restart approval: it was running when the checkpoint was taken, and restarting it may repeat external effects that already committed. Approve it by returning true from restore.restartInvocations (after reconciling committed writes), or declare a read-only service safe to rerun with fromPromise(run, { restartSafe: true }) / fromCallback(run, { restartSafe: true })`,
        )

      return { persisted }
    },
  )
  const timerIds = new Set<string>()
  const timers: PersistedTimer[] = snapshot.timers.map(
    (value: unknown, index: number) => {
      const at = `snapshot.timers[${index}]`
      const timer = record(value, at)

      fields(timer, ["id", "ownerId", "remaining"], at)

      if (
        typeof timer.id !== "string" ||
        timerIds.has(timer.id) ||
        typeof timer.ownerId !== "string" ||
        !activeSet.has(timer.ownerId)
      )
        invalid(at, "expected unique timer on an active owner")

      if (
        !model.byId
          .get(timer.ownerId)
          ?.afters.some((after) => after.id === timer.id)
      )
        invalid(`${at}.id`, "unknown delayed transition")

      if (
        typeof timer.remaining !== "number" ||
        !Number.isFinite(timer.remaining) ||
        timer.remaining < 0
      )
        invalid(
          `${at}.remaining`,
          "expected finite nonnegative remaining delay",
        )
      timerIds.add(timer.id)

      return {
        id: timer.id,
        ownerId: timer.ownerId,
        remaining: timer.remaining,
      }
    },
  )

  return {
    state: {
      context: deepFreeze(context),
      active,
      history,
      completed,
      status,
      ...(Object.hasOwn(raw, "output") ? { output: raw.output } : {}),
      ...(status === "error" ? { error: restoreFailure(raw.error) } : {}),
    },
    invocations,
    timers,
  }
}
