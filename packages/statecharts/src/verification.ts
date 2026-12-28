import type { ActorOutput, SourceEmissions } from "./service-types.js"
import { createControlledActor } from "./actor.js"
import { jsonValue } from "./json.js"
import { isEvent } from "./validation.js"
import type {
  ActorLogic,
  ActorOptions,
  Clock,
  EventObject,
  InspectionEvent,
  JsonValue,
  Machine,
  Snapshot,
} from "./types.js"
import { ServiceCases } from "./verification-types.js"
import type {
  CheckDefinition,
  CheckOptions,
  ScenarioDefinition,
  ScenarioOptions,
  ScenarioRecording,
  ServiceCaseOptions,
  VerificationFrame,
  VerificationInspection,
  VerificationObservation,
  VerificationReport,
  VerificationService,
  VerificationStep,
} from "./verification-types.js"
export type * from "./verification-types.js"
export {
  parseVerificationReport,
  formatVerificationReport,
} from "./verification-report.js"

type CasesForSource<S, O, Em extends EventObject> = ServiceCaseOptions<O, Em> &
  (S extends { readonly logicType: "promise" }
    ? {
        readonly emit?: never
        readonly error?: never
        readonly startup?: never
      }
    : S extends { readonly logicType: "callback" }
      ? { readonly resolve?: never; readonly reject?: never }
      : {})

/** Typed examples replace a source, never its application's implementation registry. */
export function serviceCases<
  O,
  I,
  Em extends EventObject,
  S extends ActorLogic<O, I, Em>,
>(
  source: S & ActorLogic<O, I, Em>,
  examples: CasesForSource<
    NoInfer<S>,
    NoInfer<ActorOutput<S>>,
    NoInfer<SourceEmissions<S>>
  >,
): ServiceCases {
  const result = new ServiceCases(
    source,
    examples.resolve ?? [],
    examples.reject ?? [],
    examples.emit ?? [],
    examples.error ?? [],
    examples.startup ?? [],
  )

  if (
    source.logicType === "promise" &&
    (result.emit.length || result.error.length || result.startup.length)
  )
    throw new TypeError(
      "serviceCases: promise sources accept resolve/reject cases, not stream events",
    )

  if (
    source.logicType === "callback" &&
    (result.resolve.length || result.reject.length)
  )
    throw new TypeError(
      "serviceCases: callback sources accept emit/error cases, not finite completion",
    )

  for (const value of [...result.resolve, ...result.reject, ...result.error])
    if (value !== undefined) jsonValue(value, "serviceCases.value")

  for (const event of [...result.emit, ...result.startup]) {
    if (!isEvent(event))
      throw new TypeError("serviceCases.event: expected an object event")
    jsonValue(event, "serviceCases.event")
  }

  return result
}

class VerificationClock implements Clock {
  time = 0
  private sequence = 0
  private readonly tasks = new Map<
    number,
    { at: number; callback: () => void }
  >()
  now = (): number => this.time
  setTimeout(callback: () => void, delay: number): number {
    const id = ++this.sequence

    if (!Number.isFinite(this.time + delay))
      throw new RangeError(
        "verification.clock: timer deadline exceeds finite virtual time",
      )
    this.tasks.set(id, { at: this.time + delay, callback })

    return id
  }
  clearTimeout(id: unknown): void {
    if (typeof id === "number") this.tasks.delete(id)
  }
  next(): number | undefined {
    let at = Infinity

    for (const task of this.tasks.values()) at = Math.min(at, task.at)

    return at === Infinity ? undefined : at - this.time
  }
  fire(delay: number): void {
    if (delay !== this.next())
      throw new Error("replay.timer: deadline no longer matches the trace")
    this.time += delay

    // One host timer callback per exploration operation. Equal-deadline callbacks
    // retain registration order; events/service completions may occur between them.
    for (const [id, task] of this.tasks) {
      if (task.at !== this.time) continue
      this.tasks.delete(id)
      task.callback()

      return
    }
  }
}

interface ControlledService {
  readonly id: number
  readonly invocationId: string
  readonly nodeId: string
  readonly input: unknown
  readonly examples: ServiceCases
  readonly signal: AbortSignal
  readonly kind: "promise" | "callback"
  settled: boolean
  disposals: number
  resolve(value: unknown): void
  reject(error: unknown): void
  emit(event: EventObject): void
  error(error: unknown): void
}

function errorData(value: unknown): JsonValue {
  return value instanceof Error
    ? { name: value.name, message: value.message }
    : value === undefined
      ? null
      : jsonValue(value, "verification.error")
}

function serviceState(service: ControlledService): VerificationService {
  return {
    id: service.id,
    invocationId: service.invocationId,
    nodeId: service.nodeId,
    kind: service.kind,
    aborted: service.signal.aborted,
    settled: service.settled,
    disposals: service.disposals,
    ...(service.input === undefined
      ? {}
      : { input: jsonValue(service.input, "verification.service.input") }),
  }
}

function inspectionEvent(event: EventObject): JsonValue {
  if (!event.type.startsWith("relayweave."))
    return jsonValue(event, "verification.inspection.event")

  // Runtime events contain optional undefined input/output and Error objects.
  // Their inert inspection form omits absent fields; application cases stay strict JSON.
  return jsonValue(
    Object.fromEntries(
      Object.entries(event).flatMap(([key, value]) =>
        value === undefined
          ? []
          : [[key, key === "error" ? errorData(value) : value]],
      ),
    ),
    "verification.inspection.event",
  )
}

function inspectionData(event: InspectionEvent): VerificationInspection {
  return {
    type: event.type,
    ...(event.nodeId === undefined ? {} : { nodeId: event.nodeId }),
    ...(event.transitionId === undefined
      ? {}
      : { transitionId: event.transitionId }),
    ...(event.invocationId === undefined
      ? {}
      : { invocationId: event.invocationId }),
    ...(event.result === undefined ? {} : { result: event.result }),
    ...(event.event === undefined
      ? {}
      : { event: inspectionEvent(event.event) }),
  }
}

function validateOptions<C, E extends EventObject, I, O>(
  options: CheckOptions<C, E, I, O>,
): readonly I[] {
  if (!options.name?.trim())
    throw new TypeError("check.name: expected a nonempty name")

  for (const key of ["depth", "executions"] as const) {
    const value = options.bounds?.[key]

    if (!Number.isSafeInteger(value) || value < (key === "depth" ? 0 : 1))
      throw new TypeError(
        `check.bounds.${key}: expected ${key === "depth" ? "a nonnegative" : "a positive"} safe integer`,
      )
  }

  if (!Array.isArray(options.events))
    throw new TypeError(
      "check.events: expected an array of finite event examples",
    )

  for (const event of options.events) {
    if (!isEvent(event) || event.type.startsWith("relayweave."))
      throw new TypeError(
        "check.events: expected application events, not runtime-owned relayweave events",
      )
    jsonValue(event, "check.events")
  }

  if (!options.invariants || Object.keys(options.invariants).length === 0)
    throw new TypeError(
      "check.invariants: declare at least one requirement; an empty check cannot pass",
    )

  for (const [name, invariant] of Object.entries(options.invariants))
    if (!name.trim() || typeof invariant !== "function")
      throw new TypeError(
        "check.invariants: expected named predicate functions",
      )
  const sources = new Set<object>()

  for (const cases of options.services ?? []) {
    if (sources.has(cases.source))
      throw new TypeError(
        "check.services: duplicate cases for one actor source",
      )
    sources.add(cases.source)
  }

  const inputs = options.inputs ?? [undefined as I]

  if (!Array.isArray(inputs) || inputs.length === 0)
    throw new TypeError("check.inputs: expected at least one initial input")

  for (const input of inputs)
    if (input !== undefined) jsonValue(input, "check.inputs")

  return inputs
}

type ExecutionOptions<C, E extends EventObject, O> = {
  readonly name: string
  readonly events: readonly E[]
  readonly services?: readonly ServiceCases[]
  readonly invariants: Readonly<
    Record<
      string,
      (
        snapshot: Snapshot<C, unknown, O, E>,
        observation: VerificationObservation<E>,
      ) => boolean
    >
  >
  readonly bounds: { readonly depth: number; readonly executions: number }
  readonly timers?: boolean
  readonly stop?: boolean
}

interface Execution<E extends EventObject> {
  readonly frames: readonly VerificationFrame<E>[]
  readonly choices: readonly VerificationStep<E>[]
  readonly violation?: string
}

async function execute<C, E extends EventObject, I, O, Em extends EventObject>(
  machine: Machine<C, E, I, O, Em>,
  options: ExecutionOptions<C, E, O>,
  input: I | undefined,
  steps: readonly VerificationStep<E>[],
  checked: Set<string>,
): Promise<Execution<E>> {
  const clock = new VerificationClock()
  const services: ControlledService[] = []
  const frames: VerificationFrame<E>[] = []
  let macrosteps = 0
  const observed: {
    snapshot: Snapshot<C, unknown, O, E>
    frame: VerificationFrame<E>
  }[] = []
  let inspections: VerificationInspection[] = []
  let configurationError: unknown
  let index = 0
  let step: VerificationStep<E> | null = null
  const snapshotFrame = (
    snapshot: Snapshot<C, unknown, O, E>,
  ): VerificationFrame<E> => ({
    index,
    step,
    time: clock.time,
    snapshot: {
      value: jsonValue(snapshot.value, "verification.snapshot.value"),
      context: jsonValue(snapshot.context, "verification.snapshot.context"),
      status: snapshot.status,
      active: [...snapshot.active],
      ...(snapshot.output === undefined
        ? {}
        : {
            output: jsonValue(snapshot.output, "verification.snapshot.output"),
          }),
      ...(snapshot.error === undefined
        ? {}
        : { error: errorData(snapshot.error) }),
    },
    services: services.map(serviceState),
    inspections: [...inspections],
  })
  const actor = createControlledActor(
    machine,
    {
      input: structuredClone(input),
      clock,
      // Actor failures are recorded as verification data, not host-reported.
      reportError() {},
      inspect(event) {
        // Inspection observers must not throw into the runtime's host-error path.
        try {
          inspections.push(inspectionData(event))
        } catch (error) {
          configurationError ??= error
        }
      },
      // ScenarioOptions permits omission only when undefined is assignable to I.
    } as ActorOptions<I>,
    {
      beforeStep() {
        if (++macrosteps > 1000) {
          configurationError = new Error(
            "Verification operation exceeded 1000 runtime macrosteps; possible reentrant service/event cycle",
          )

          throw configurationError
        }
      },
      source(source, invocationId, nodeId, serviceInput) {
        const examples = options.services?.find(
          (cases) => cases.source === source,
        )

        if (!examples || !("logicType" in source)) {
          const error = new TypeError(
            `${nodeId}.invoke.${invocationId}: declare serviceCases for every invoked promise/callback source; real services are never executed`,
          )

          configurationError ??= error

          throw error
        }

        const createService = (
          kind: "promise" | "callback",
          signal: AbortSignal,
          sendBack: (event: EventObject) => void,
          sendError: ((error: unknown) => void) | undefined,
          resolvePromise?: (value: unknown) => void,
          rejectPromise?: (error: unknown) => void,
        ): ControlledService => {
          const service: ControlledService = {
            id: services.length,
            invocationId,
            nodeId,
            input: structuredClone(serviceInput),
            examples,
            signal,
            kind,
            settled: false,
            disposals: 0,
            resolve(value) {
              if (kind !== "promise")
                throw new Error("replay.resolve: not a promise service")

              if (!resolvePromise)
                throw new Error("replay.resolve: promise resolver unavailable")
              service.settled = true
              resolvePromise(structuredClone(value))
            },
            reject(error) {
              if (kind !== "promise")
                throw new Error("replay.reject: not a promise service")

              if (!rejectPromise)
                throw new Error("replay.reject: promise rejecter unavailable")
              service.settled = true
              rejectPromise(structuredClone(error))
            },
            emit: sendBack,
            error(error) {
              if (!sendError)
                throw new Error("replay.error: callback error channel missing")
              sendError(structuredClone(error))
            },
          }

          services.push(service)

          return service
        }

        const logic: ActorLogic<unknown, unknown, EventObject> =
          source.logicType === "promise"
            ? {
                logicType: "promise",
                run(_input, signal, sendBack, sendError) {
                  let resolve!: (value: unknown) => void
                  let reject!: (error: unknown) => void
                  const promise = new Promise<unknown>((yes, no) => {
                    resolve = yes
                    reject = no
                  })

                  createService(
                    "promise",
                    signal,
                    sendBack,
                    sendError,
                    resolve,
                    reject,
                  )

                  return promise
                },
              }
            : {
                logicType: "callback",
                run(_input, signal, sendBack, sendError) {
                  const service = createService(
                    "callback",
                    signal,
                    sendBack,
                    sendError,
                  )

                  for (const event of examples.startup)
                    sendBack(structuredClone(event))

                  return () => {
                    service.disposals++
                  }
                },
              }

        return logic
      },
    },
  )
  const subscription = actor.subscribe((snapshot) => {
    if (configurationError !== undefined) return

    try {
      observed.push({ snapshot, frame: snapshotFrame(snapshot) })
      inspections = []
    } catch (error) {
      configurationError ??= error
    }
  })
  const checkObserved = (): string | undefined => {
    if (configurationError !== undefined) throw configurationError

    if (observed.length === 0) {
      const snapshot = actor.getSnapshot()

      observed.push({ snapshot, frame: snapshotFrame(snapshot) })
    }

    for (const item of observed.splice(0)) {
      frames.push(item.frame)
      const observation: VerificationObservation<E> = {
        step: item.frame.step,
        time: item.frame.time,
        services: item.frame.services,
        inspections: item.frame.inspections,
      }

      for (const [name, invariant] of Object.entries(options.invariants)) {
        const result: unknown = invariant(item.snapshot, observation)

        if (typeof result !== "boolean")
          throw new TypeError(
            `check.invariants.${name}: expected a synchronous boolean result`,
          )
        checked.add(name)

        if (!result) return name
      }

      if (item.snapshot.status === "error")
        return "Actor execution must not fail"
    }

    return undefined
  }

  try {
    actor.start()
    let violation = checkObserved()

    if (violation) return { frames, choices: [], violation }

    for (const operation of steps) {
      macrosteps = 0
      index++
      step = operation
      inspections = []

      if (operation.type === "event")
        actor.send(structuredClone(operation.event) as E)
      else if (operation.type === "timer") clock.fire(operation.delay)
      else if (operation.type === "stop") actor.stop()
      else {
        const service = services[operation.service]

        if (!service)
          throw new Error(
            `replay.service.${operation.service}: invocation does not exist`,
          )
        const values = service.examples[operation.type]

        if (operation.outcome < 0 || operation.outcome >= values.length)
          throw new Error(
            "replay.outcome: case is outside the declared service examples",
          )
        const value = values[operation.outcome]

        if (
          (operation.type === "resolve" || operation.type === "reject") &&
          service.settled
        )
          throw new Error("replay.service: a promise cannot settle twice")

        if (operation.type === "resolve") service.resolve(value)
        else if (operation.type === "reject") service.reject(value)
        else if (operation.type === "emit") {
          if (!isEvent(value)) throw new Error("replay.emit: expected an event")
          service.emit(structuredClone(value))
        } else service.error(value)
      }

      // Controlled promise sources are native promises of inert data. Their one
      // runtime settlement callback runs before this microtask continuation.
      await Promise.resolve()
      violation = checkObserved()

      if (violation) return { frames, choices: [], violation }
    }

    const choices: VerificationStep<E>[] = options.events.map((event) => ({
      type: "event",
      event,
    }))

    if (options.stop && actor.getSnapshot().status === "active")
      choices.push({ type: "stop" })

    if (options.timers !== false) {
      const delay = clock.next()

      if (delay !== undefined) choices.push({ type: "timer", delay })
    }

    for (const service of services) {
      const kinds =
        service.kind === "promise"
          ? (["resolve", "reject"] as const)
          : (["emit", "error"] as const)

      if (service.kind === "promise" && service.settled) continue

      for (const type of kinds)
        for (const [outcome, value] of service.examples[type].entries())
          choices.push({
            type,
            service: service.id,
            outcome,
            ...(value === undefined
              ? {}
              : { value: jsonValue(value, "verification.outcome") }),
          })
    }

    return { frames, choices }
  } finally {
    subscription.unsubscribe()
    actor.stop()
  }
}

export async function checkMachine<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
>(
  machine: Machine<C, E, I, O, Em>,
  options: CheckOptions<NoInfer<C>, NoInfer<E>, NoInfer<I>, NoInfer<O>>,
): Promise<VerificationReport<E>> {
  const inputs = validateOptions(options)
  const graph = machine.getGraph()
  const checked = new Set<string>()
  const base = {
    version: 1 as const,
    name: options.name,
    graph,
    scope: {
      ...options.bounds,
      inputs: inputs.length,
      events: options.events,
      services: options.services?.length ?? 0,
      timers: options.timers !== false,
      stop: options.stop === true,
    },
  }
  // Full prefixes, not visible-state hashes: identical snapshots can have
  // different history, pending services, timer order or invocation generations.
  const queue: {
    inputIndex: number
    steps: readonly VerificationStep<E>[]
  }[] = inputs.map((_input, inputIndex) => ({ inputIndex, steps: [] }))
  let cursor = 0

  while (cursor < queue.length && cursor < options.bounds.executions) {
    const item = queue[cursor++]!

    try {
      const input = inputs[item.inputIndex]!
      const result = await execute(machine, options, input, item.steps, checked)

      if (result.violation)
        return {
          ...base,
          status: "violated",
          explored: cursor,
          checked: [...checked],
          counterexample: {
            rule: result.violation,
            inputIndex: item.inputIndex,
            ...(input === undefined
              ? {}
              : { input: jsonValue(input, "verification.input") }),
            frames: result.frames,
          },
        }

      if (item.steps.length < options.bounds.depth)
        for (const choice of result.choices) {
          // Only retain work that could fit the explicit execution budget plus
          // one sentinel. Never allocate an exponential frontier unnecessarily.
          if (queue.length > options.bounds.executions) break
          queue.push({
            inputIndex: item.inputIndex,
            steps: [...item.steps, choice],
          })
        }
    } catch (error) {
      return {
        ...base,
        status: "incomplete",
        explored: cursor,
        checked: [...checked],
        reason: error instanceof Error ? error.message : String(error),
      }
    }
  }

  return {
    ...base,
    status: cursor < queue.length ? "incomplete" : "bounded",
    explored: cursor,
    checked: [...checked],
    ...(cursor < queue.length
      ? {
          reason:
            "Execution budget exhausted before all declared paths were checked",
        }
      : {}),
  }
}

export function defineCheck<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
>(
  machine: Machine<C, E, I, O, Em>,
  options: CheckOptions<NoInfer<C>, NoInfer<E>, NoInfer<I>, NoInfer<O>>,
): CheckDefinition {
  validateOptions(options)

  return {
    kind: "relayweave.check.v1",
    name: options.name,
    run: () => checkMachine(machine, options),
  }
}

export async function replayCheck<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
>(
  machine: Machine<C, E, I, O, Em>,
  options: CheckOptions<NoInfer<C>, NoInfer<E>, NoInfer<I>, NoInfer<O>>,
  steps: readonly VerificationStep<NoInfer<E>>[],
  inputIndex = 0,
): Promise<readonly VerificationFrame<E>[]> {
  const inputs = validateOptions(options)

  if (
    !Number.isSafeInteger(inputIndex) ||
    inputIndex < 0 ||
    inputIndex >= inputs.length
  )
    throw new TypeError("replay.inputIndex: outside declared input examples")

  if (steps.length > options.bounds.depth)
    throw new TypeError("replay.steps: exceeds the declared depth")

  for (const step of steps) {
    if (
      step.type === "event" &&
      !options.events.some(
        (event) => JSON.stringify(event) === JSON.stringify(step.event),
      )
    )
      throw new TypeError("replay.event: not among the declared event examples")

    if (step.type === "stop" && !options.stop)
      throw new TypeError("replay.stop: not enabled")

    if (step.type === "timer" && options.timers === false)
      throw new TypeError("replay.timer: not enabled")
  }

  const execution = await execute(
    machine,
    options,
    inputs[inputIndex]!,
    steps,
    new Set(),
  )

  return execution.frames
}

function validateScenario<E extends EventObject, I>(
  options: ScenarioOptions<E, I>,
): readonly E[] {
  if (typeof options.name !== "string" || !options.name.trim())
    throw new TypeError("scenario.name: expected a nonempty name")

  if (!Array.isArray(options.steps))
    throw new TypeError("scenario.steps: expected an array")

  if (options.input !== undefined) jsonValue(options.input, "scenario.input")

  if (options.services !== undefined && !Array.isArray(options.services))
    throw new TypeError("scenario.services: expected an array of ServiceCases")

  const cases = options.services ?? []
  const sources = new Set<object>()

  for (const [index, entry] of cases.entries()) {
    if (!(entry instanceof ServiceCases))
      throw new TypeError(`scenario.services[${index}]: expected ServiceCases`)

    if (sources.has(entry.source))
      throw new TypeError(
        `scenario.services[${index}]: duplicate cases for one actor source`,
      )
    sources.add(entry.source)
  }

  const events = new Map<string | undefined, E>()

  for (const [index, step] of options.steps.entries()) {
    const path = `scenario.steps[${index}]`

    if (
      step === null ||
      typeof step !== "object" ||
      !Object.hasOwn(step, "type")
    )
      throw new TypeError(`${path}: expected a VerificationStep object`)

    jsonValue(step, path)

    if (step.type === "event") {
      if (!isEvent(step.event) || step.event.type.startsWith("relayweave."))
        throw new TypeError(`${path}.event: expected an application event`)
      jsonValue(step.event, `${path}.event`)
      const event = step.event
      const key = JSON.stringify(event)

      if (!events.has(key)) events.set(key, event)
    } else if (
      step.type === "resolve" ||
      step.type === "reject" ||
      step.type === "emit" ||
      step.type === "error"
    ) {
      if (!Number.isSafeInteger(step.service) || step.service < 0)
        throw new TypeError(
          `${path}.service: expected a nonnegative safe integer`,
        )

      if (!Number.isSafeInteger(step.outcome) || step.outcome < 0)
        throw new TypeError(
          `${path}.outcome: expected a nonnegative safe integer`,
        )

      if (step.value !== undefined) jsonValue(step.value, `${path}.value`)
    } else if (step.type === "timer") {
      if (!Number.isFinite(step.delay) || step.delay < 0)
        throw new TypeError(
          `${path}.delay: expected a nonnegative finite number`,
        )
    } else if (step.type !== "stop") {
      throw new TypeError(`${path}.type: expected a VerificationStep type`)
    }
  }

  return [...events.values()]
}

async function recordScenarioExecution<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
>(
  machine: Machine<C, E, I, O, Em>,
  options: ScenarioOptions<E, I>,
  events: readonly E[],
  input: I | undefined,
): Promise<ScenarioRecording<E>> {
  const executionOptions: ExecutionOptions<C, E, O> = {
    name: options.name,
    events,
    ...(options.services === undefined ? {} : { services: options.services }),
    invariants: {},
    bounds: { depth: options.steps.length, executions: 1 },
    timers: true,
    stop: true,
  }

  try {
    const execution = await execute(
      machine,
      executionOptions,
      input,
      options.steps,
      new Set(),
    )

    return {
      version: 1,
      name: options.name,
      machineId: machine.id,
      status: "recorded",
      ...(input === undefined
        ? {}
        : { input: jsonValue(input, "scenario.input") }),
      steps: options.steps,
      frames: execution.frames,
    }
  } catch (error) {
    return {
      version: 1,
      name: options.name,
      machineId: machine.id,
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
      ...(input === undefined
        ? {}
        : { input: jsonValue(input, "scenario.input") }),
      steps: options.steps,
      frames: [],
    }
  }
}

export function defineScenario<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
>(
  machine: Machine<C, E, I, O, Em>,
  options: ScenarioOptions<NoInfer<E>, NoInfer<I>>,
): ScenarioDefinition {
  const events = validateScenario(options)
  const input = options.input

  return {
    kind: "relayweave.scenario.v1",
    name: options.name,
    machine,
    record: () => recordScenarioExecution(machine, options, events, input),
  }
}

export async function recordScenario<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
>(
  machine: Machine<C, E, I, O, Em>,
  options: ScenarioOptions<NoInfer<E>, NoInfer<I>>,
): Promise<ScenarioRecording<E>> {
  const events = validateScenario(options)

  return recordScenarioExecution(machine, options, events, options.input)
}
