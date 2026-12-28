import type {
  ActorSource,
  EventObject,
  GraphModel,
  JsonValue,
  Snapshot,
} from "./types.js"

export type VerificationStatus = "bounded" | "violated" | "incomplete"
export type VerificationStep<E extends EventObject = EventObject> =
  | { readonly type: "event"; readonly event: E }
  | {
      readonly type: "resolve" | "reject" | "emit" | "error"
      readonly service: number
      readonly outcome: number
      readonly value?: JsonValue
    }
  | { readonly type: "timer"; readonly delay: number }
  | { readonly type: "stop" }

export interface VerificationService {
  readonly id: number
  readonly invocationId: string
  readonly nodeId: string
  readonly kind: "promise" | "callback"
  readonly aborted: boolean
  readonly settled: boolean
  readonly disposals: number
  readonly input?: JsonValue
}

export interface VerificationInspection {
  readonly type: string
  readonly nodeId?: string
  readonly transitionId?: string
  readonly invocationId?: string
  readonly result?: boolean
  readonly event?: JsonValue
}

export interface VerificationFrame<E extends EventObject = EventObject> {
  /** External exploration operation; several settled publications can share an index. */
  readonly index: number
  readonly step: VerificationStep<E> | null
  readonly time: number
  readonly snapshot: {
    readonly value: JsonValue
    readonly context: JsonValue
    readonly status: "active" | "done" | "stopped" | "error"
    readonly active: readonly string[]
    readonly output?: JsonValue
    readonly error?: JsonValue
  }
  readonly services: readonly VerificationService[]
  readonly inspections: readonly VerificationInspection[]
}

/** Inert report: importing it never loads definitions or executes a trace. */
export interface VerificationReport<E extends EventObject = EventObject> {
  readonly version: 1
  readonly name: string
  readonly graph: GraphModel
  readonly status: VerificationStatus
  readonly explored: number
  readonly scope: {
    readonly depth: number
    readonly executions: number
    readonly inputs: number
    readonly events: readonly E[]
    readonly services: number
    readonly timers: boolean
    readonly stop: boolean
  }
  readonly checked: readonly string[]
  readonly reason?: string
  readonly counterexample?: {
    readonly rule: string
    readonly inputIndex: number
    readonly input?: JsonValue
    readonly frames: readonly VerificationFrame<E>[]
  }
}

declare const serviceCasesBrand: unique symbol

export class ServiceCases {
  declare private readonly [serviceCasesBrand]: void

  constructor(
    readonly source: ActorSource,
    readonly resolve: readonly unknown[],
    readonly reject: readonly unknown[],
    readonly emit: readonly EventObject[],
    readonly error: readonly unknown[],
    readonly startup: readonly EventObject[],
  ) {}
}

export interface ServiceCaseOptions<O, Em extends EventObject> {
  readonly resolve?: readonly O[]
  readonly reject?: readonly unknown[]
  readonly emit?: readonly Em[]
  readonly error?: readonly unknown[]
  /** Callback emissions during synchronous setup, before disposer registration. */
  readonly startup?: readonly Em[]
}

export interface VerificationObservation<E extends EventObject = EventObject> {
  readonly step: VerificationStep<E> | null
  readonly time: number
  readonly services: readonly VerificationService[]
  readonly inspections: readonly VerificationInspection[]
}

export type CheckOptions<C, E extends EventObject, I, O> = {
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
} & (undefined extends I
  ? { readonly inputs?: readonly I[] }
  : { readonly inputs: readonly I[] })

export type ScenarioOptions<E extends EventObject, I> = {
  readonly name: string
  readonly services?: readonly ServiceCases[]
  readonly steps: readonly VerificationStep<E>[]
} & (undefined extends I ? { readonly input?: I } : { readonly input: I })

export interface ScenarioDefinition {
  readonly kind: "relayweave.scenario.v1"
  readonly name: string
  /** Identity-only machine reference for associating scenarios with exports. */
  readonly machine: object
  record(): Promise<ScenarioRecording>
}

export interface ScenarioRecording<E extends EventObject = EventObject> {
  readonly version: 1
  readonly name: string
  readonly machineId: string
  readonly status: "recorded" | "failed"
  readonly error?: string
  readonly input?: JsonValue
  readonly steps: readonly VerificationStep<E>[]
  readonly frames: readonly VerificationFrame<E>[]
}

export interface CheckDefinition {
  readonly kind: "relayweave.check.v1"
  readonly name: string
  run(): Promise<VerificationReport>
}
