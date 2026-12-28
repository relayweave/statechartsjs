import type { GraphModel, JsonValue } from "@relayweave/statecharts"
import type { MachineSource } from "./source.js"
import type {
  ScenarioDefinition,
  ScenarioRecording,
} from "@relayweave/statecharts/verification"

export type EndingTone = "success" | "failure" | "neutral"
export interface ExplorerConfig {
  readonly disruptionEvents: readonly string[]
  readonly endings: Readonly<Record<string, EndingTone>>
}
export const defaultExplorerConfig: ExplorerConfig = {
  disruptionEvents: [],
  endings: {},
}
/** Why a module failed to load. `file` is set when the failure is in another project file than the module's own. */
export interface ModuleFailure {
  readonly message: string
  readonly file?: string
  readonly line?: number
}
export interface CatalogEntry {
  readonly key: string
  readonly name: string
  readonly file: string
  readonly dir: string
  readonly line: number
  readonly stateCount: number
  readonly scenarioCount: number
  readonly error?: ModuleFailure
}
export interface ExplorerCatalog {
  readonly version: 1
  readonly root: string
  readonly pattern: string
  readonly machines: readonly CatalogEntry[]
  readonly scenarioErrors: readonly {
    readonly file: string
    readonly message: string
  }[]
}
export interface PathCondition {
  readonly kind: "guard" | "service" | "event" | "timer"
  readonly text: string
  readonly edgeId: string
}
export interface RouteChip {
  readonly label: string
  readonly stateId?: string
  readonly tone: "default" | "disruption" | "final" | "elided"
}
export interface PathScenarioRef {
  readonly id: string
  readonly name: string
  readonly steps: number
  readonly virtualMs: number
}
/** One fired transition of a path, in firing order (repeats kept). */
export interface PathTransition {
  readonly edgeId: string
  /** Active leaves the transition leaves. */
  readonly exits: readonly string[]
  /** Active leaves the transition enters. */
  readonly enters: readonly string[]
}
export interface PathFlow {
  readonly id: string
  readonly name: string
  readonly ending: string
  readonly endingLabel: string
  readonly endingTone: EndingTone
  readonly nodeIds: readonly string[]
  readonly edgeIds: readonly string[]
  readonly transitions: readonly PathTransition[]
  readonly route: readonly RouteChip[]
  readonly conditions: readonly PathCondition[]
  readonly scenarios: readonly PathScenarioRef[]
  readonly mayRepeat: boolean
}
export interface Disruption {
  readonly edgeId: string
  readonly event: string
  readonly from: string
  readonly to: string
  readonly why: string
  readonly pathId?: string
}
export interface Detour {
  readonly edgeId: string
  readonly event: string
  readonly from: string
  readonly to: string
  readonly loops: boolean
}
export type EdgeKind = "normal" | "disruption" | "detour"
export interface MachineAnalysis {
  readonly version: 1
  readonly initialStateIds: readonly string[]
  readonly endings: readonly {
    readonly id: string
    readonly label: string
    readonly tone: EndingTone
  }[]
  readonly paths: readonly PathFlow[]
  readonly disruptions: readonly Disruption[]
  readonly detours: readonly Detour[]
  readonly edgeKinds: Readonly<Record<string, EdgeKind>>
  readonly counts: {
    readonly states: number
    readonly endings: number
    readonly guards: number
    readonly disruptions: number
  }
  readonly truncated: boolean
}
export interface ScenarioStep {
  readonly index: number
  readonly kind: "start" | "event" | "service" | "timer" | "stop"
  readonly label: string
  readonly disruption: boolean
  /** True for an event step that no transition handled, so it changed nothing. */
  readonly ignored?: boolean
  readonly event?: JsonValue
  readonly active: readonly string[]
  readonly edgeIds: readonly string[]
  readonly status: "active" | "done" | "stopped" | "error"
  readonly time: number
  readonly context: JsonValue
}
export interface ExplorerScenario {
  readonly id: string
  readonly name: string
  readonly file: string
  readonly status: "recorded" | "failed"
  readonly error?: string
  readonly steps: readonly ScenarioStep[]
  readonly virtualMs: number
  readonly edgeIds: readonly string[]
  readonly covers: readonly string[]
}
export interface ExplorerMachine {
  readonly version: 1
  readonly entry: CatalogEntry
  readonly graph: GraphModel
  readonly analysis: MachineAnalysis
  readonly scenarios: readonly ExplorerScenario[]
}
export interface LoadedModule {
  readonly file: string
  readonly dir: string
  readonly kind: "machine" | "scenarios"
  readonly source?: string
  readonly exports?: Readonly<Record<string, unknown>>
  readonly error?: ModuleFailure
}
export interface ExplorerProject {
  readonly catalog: ExplorerCatalog
  machine(key: string): Promise<ExplorerMachine>
  locate(
    key: string,
  ): { readonly file: string; readonly line: number } | undefined
  /** The machine's source file for the code view; only for catalogued machines. */
  source(key: string): MachineSource | undefined
}
export type FlowsTab = "paths" | "scenarios" | "disruptions" | "detours"
/** How a travelling scenario token is drawn. */
export type TokenStyle = "dot" | "comet" | "chip"
export interface LayerState {
  readonly guards: boolean
  readonly disruptions: boolean
  readonly detours: boolean
  readonly parallel: boolean
}
export interface ExplorerViewState {
  readonly machine?: string
  readonly path?: string
  readonly state?: string
  readonly tab: FlowsTab
  readonly layers: LayerState
  readonly focus: boolean
  readonly scenario?: string
  readonly step?: number
  readonly token?: TokenStyle
  readonly trail?: boolean
  /** The code view is open. */
  readonly code?: boolean
}
export const defaultViewState: ExplorerViewState = {
  tab: "paths",
  layers: { guards: true, disruptions: true, detours: true, parallel: true },
  focus: false,
}
export type { GraphModel, JsonValue, ScenarioDefinition, ScenarioRecording }
