import {
  parseGraph,
  type GraphModel,
  type JsonValue,
} from "@relayweave/statecharts"
import type {
  ScenarioDefinition,
  ScenarioRecording,
  VerificationFrame,
  VerificationInspection,
  VerificationStep,
} from "@relayweave/statecharts/verification"
import { analyzeMachine } from "./analysis.js"
import type {
  CatalogEntry,
  ExplorerConfig,
  ExplorerMachine,
  ExplorerProject,
  ExplorerScenario,
  LoadedModule,
  MachineAnalysis,
  ScenarioStep,
} from "./types.js"
import type { MachineSource } from "./source.js"

function slugName(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "scenario"
  )
}

function stepLabel(
  step: VerificationStep | null,
  frame: VerificationFrame,
  graph: GraphModel,
): {
  kind: ScenarioStep["kind"]
  label: string
  disruption: boolean
  event?: JsonValue
} {
  if (!step) return { kind: "start", label: "start", disruption: false }

  if (step.type === "event")
    return {
      kind: "event",
      label: step.event.type,
      disruption: false,
      event: step.event as JsonValue,
    }

  if (step.type === "timer")
    return { kind: "timer", label: `after ${step.delay}ms`, disruption: false }

  if (step.type === "stop")
    return { kind: "stop", label: "stop", disruption: false }
  const service =
    frame.services.find((item) => item.id === step.service)?.invocationId ??
    graph.nodes.flatMap((node) => node.invokes).at(step.service)?.id ??
    String(step.service)
  const reject = step.type === "reject" || step.type === "error"
  // Generated invocation ids (`<state>:invoke:<n>`) read better as their source name.
  const generated = graph.nodes
    .flatMap((node) => node.invokes)
    .find((item) => item.id === service && /:invoke:\d+$/.test(item.id))

  return {
    kind: "service",
    label: `${step.type} ${generated?.src ?? service}`,
    disruption: reject,
  }
}

function inspectedEventType(inspection: VerificationInspection) {
  const event = inspection.event

  return typeof event === "object" && event !== null && "type" in event
    ? event.type
    : undefined
}

/**
 * An external event is ignored when the first transition decision made for it found no
 * handler. Events the machine raises itself are decided later in the same frame, so an
 * unhandled internal event never marks the scenario's own step as ignored.
 */
function isIgnored(
  eventType: string,
  inspections: readonly VerificationInspection[],
): boolean {
  const decision = inspections.find(
    (inspection) =>
      (inspection.type === "transition" ||
        inspection.type === "no-transition") &&
      inspectedEventType(inspection) === eventType,
  )

  return decision?.type === "no-transition"
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)]
}

export function explorerScenario(
  recording: ScenarioRecording,
  file: string,
  graph: GraphModel,
  analysis: MachineAnalysis,
  id: string,
): ExplorerScenario {
  if (recording.status === "failed")
    return {
      id,
      name: recording.name,
      file,
      status: "failed",
      ...(recording.error === undefined ? {} : { error: recording.error }),
      steps: [],
      virtualMs: 0,
      edgeIds: [],
      covers: [],
    }
  const groups = new Map<number, VerificationFrame[]>()

  for (const frame of recording.frames) {
    const items = groups.get(frame.index) ?? []

    items.push(frame)
    groups.set(frame.index, items)
  }

  const steps: ScenarioStep[] = []
  const fired: string[] = []

  for (const [index, frames] of [...groups].toSorted(([a], [b]) => a - b)) {
    const frame = frames[frames.length - 1]!
    const labels = stepLabel(frame.step, frame, graph)
    const edgeIds = unique(
      frame.inspections.flatMap((inspection) =>
        inspection.type === "transition" && inspection.transitionId
          ? [inspection.transitionId]
          : [],
      ),
    )

    for (const edgeId of edgeIds) fired.push(edgeId)
    const edgeDisruption = edgeIds.some((edgeId) =>
      analysis.disruptions.some((item) => item.edgeId === edgeId),
    )

    steps.push({
      index,
      kind: labels.kind,
      label: labels.label,
      disruption: labels.disruption || edgeDisruption,
      ...(frame.step?.type === "event" &&
      isIgnored(frame.step.event.type, frame.inspections)
        ? { ignored: true }
        : {}),
      ...(labels.event === undefined ? {} : { event: labels.event }),
      active: frame.snapshot.active,
      edgeIds,
      status: frame.snapshot.status,
      time: frame.time,
      context: frame.snapshot.context,
    })
  }

  const edgeIds = unique(fired)
  const covers = analysis.paths
    .filter((path) => path.edgeIds.every((edgeId) => edgeIds.includes(edgeId)))
    .map((path) => path.id)

  return {
    id,
    name: recording.name,
    file,
    status: "recorded",
    steps,
    virtualMs: steps.at(-1)?.time ?? 0,
    edgeIds,
    covers,
  }
}

export function buildExplorerMachine(
  entry: CatalogEntry,
  graph: GraphModel,
  recordings: readonly {
    readonly file: string
    readonly recording: ScenarioRecording
  }[],
  config?: ExplorerConfig,
): ExplorerMachine {
  const analysis = analyzeMachine(graph, config)
  const counts = new Map<string, number>()
  const scenarios = recordings.map(({ file, recording }) => {
    const base = slugName(recording.name)
    const next = (counts.get(base) ?? 0) + 1

    counts.set(base, next)

    return explorerScenario(
      recording,
      file,
      graph,
      analysis,
      next === 1 ? base : `${base}-${next}`,
    )
  })
  const scenarioCountedAnalysis = {
    ...analysis,
    paths: analysis.paths.map((path) => ({
      ...path,
      scenarios: scenarios
        .filter(
          (scenario) =>
            scenario.status === "recorded" && scenario.covers.includes(path.id),
        )
        .map((scenario) => ({
          id: scenario.id,
          name: scenario.name,
          steps: scenario.steps.length,
          virtualMs: scenario.virtualMs,
        })),
    })),
  }

  return {
    version: 1,
    entry: { ...entry, scenarioCount: scenarios.length },
    graph,
    analysis: scenarioCountedAnalysis,
    scenarios,
  }
}

function recordDefinition(value: unknown): value is ScenarioDefinition {
  if (!value || typeof value !== "object") return false
  const candidate = value as {
    kind?: unknown
    name?: unknown
    machine?: unknown
    record?: unknown
  }

  return (
    candidate.kind === "relayweave.scenario.v1" &&
    typeof candidate.name === "string" &&
    typeof candidate.record === "function" &&
    !!candidate.machine &&
    typeof candidate.machine === "object"
  )
}

function machineExport(value: unknown): value is {
  id: string
  getGraph(): unknown
  provide: (...args: never[]) => unknown
} {
  if (!value || typeof value !== "object") return false
  const candidate = value as {
    id?: unknown
    getGraph?: unknown
    provide?: unknown
  }

  return (
    typeof candidate.id === "string" &&
    typeof candidate.getGraph === "function" &&
    typeof candidate.provide === "function"
  )
}

function lineFor(source: string | undefined, exportName: string): number {
  if (!source) return 1
  const lines = source.split("\n")
  const escaped = exportName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const index = lines.findIndex((line) =>
    new RegExp(
      `\\bexport\\s+(?:const|let|var|function|class)\\s+${escaped}\\b|\\b${escaped}\\s*,?\\s*(?:\\n|$)`,
    ).test(line),
  )

  return index < 0 ? 1 : index + 1
}

function stem(file: string): string {
  return file
    .split("/")
    .at(-1)!
    .replace(/\.(?:machine|scenarios)\.ts$/, "")
}

export function createExplorerProject(
  modules: readonly LoadedModule[],
  options: {
    readonly root: string
    readonly pattern: string
    readonly config?: ExplorerConfig
  },
): ExplorerProject {
  const catalogEntries: CatalogEntry[] = []
  const sourceByKey = new Map<string, MachineSource>()
  const graphByKey = new Map<string, GraphModel>()
  const definitionsByKey = new Map<string, ScenarioDefinition[]>()
  const scenarioFileByDefinition = new Map<ScenarioDefinition, string>()
  const scenarioErrors: { file: string; message: string }[] = []
  const identities = new Map<unknown, string>()
  const machineModules = modules.filter((module) => module.kind === "machine")
  const scenarioModules = modules.filter(
    (module) => module.kind === "scenarios",
  )
  const occupied = new Map<string, number>()
  const addEntry = (
    module: LoadedModule,
    name: string,
    exportValue: unknown,
    exportName: string,
    error?: CatalogEntry["error"],
  ): CatalogEntry => {
    const base = name.replace(/[^A-Za-z0-9._~-]/g, "-") || "machine"
    const ordinal = (occupied.get(base) ?? 0) + 1

    occupied.set(base, ordinal)
    const key = ordinal === 1 ? base : `${base}~${ordinal}`
    let stateCount = 0

    if (!error && machineExport(exportValue)) {
      try {
        const graph = parseGraph(exportValue.getGraph())

        graphByKey.set(key, graph)
        identities.set(exportValue, key)
        stateCount = graph.nodes.filter(
          (node) => node.id !== graph.id && node.type !== "history",
        ).length
      } catch (cause) {
        error = {
          message: cause instanceof Error ? cause.message : String(cause),
        }
      }
    }

    if (module.source !== undefined && !module.error)
      sourceByKey.set(key, {
        file: module.file,
        text: module.source,
        line: lineFor(module.source, exportName),
      })

    const entry: CatalogEntry = {
      key,
      name,
      file: module.file,
      dir: module.dir,
      line: module.error
        ? module.error.file === undefined
          ? (module.error.line ?? 1)
          : 1
        : lineFor(module.source, exportName),
      stateCount,
      scenarioCount: 0,
      ...(error ? { error } : {}),
    }

    catalogEntries.push(entry)

    return entry
  }

  for (const module of machineModules) {
    if (module.error) {
      addEntry(module, stem(module.file), undefined, "", module.error)
      continue
    }

    let count = 0

    for (const [exportName, exported] of Object.entries(module.exports ?? {}))
      if (machineExport(exported)) {
        addEntry(module, exported.id, exported, exportName)
        count++
      }

    if (!count)
      addEntry(module, stem(module.file), undefined, "", {
        message: "No exported statechart machine was found.",
      })
  }

  for (const module of scenarioModules) {
    if (module.error) {
      scenarioErrors.push({ file: module.file, message: module.error.message })
      continue
    }

    const value = module.exports?.default

    if (value === undefined) {
      scenarioErrors.push({
        file: module.file,
        message:
          "Scenario module must default-export a definition or non-empty array.",
      })
      continue
    }

    const values = Array.isArray(value) ? value : [value]

    if (values.length === 0) {
      scenarioErrors.push({
        file: module.file,
        message: "Scenario module must default-export a non-empty array.",
      })
      continue
    }

    for (const definition of values) {
      if (!recordDefinition(definition)) {
        scenarioErrors.push({
          file: module.file,
          message:
            "Scenario export must be a ScenarioDefinition or a non-empty array of them.",
        })
        continue
      }

      const key = identities.get(definition.machine)

      if (!key) {
        scenarioErrors.push({
          file: module.file,
          message: `Scenario ${definition.name} targets a machine that is not catalogued.`,
        })
        continue
      }

      const list = definitionsByKey.get(key) ?? []

      list.push(definition)
      definitionsByKey.set(key, list)
      scenarioFileByDefinition.set(definition, module.file)
      const entry = catalogEntries.find((item) => item.key === key)!
      const index = catalogEntries.indexOf(entry)

      catalogEntries[index] = {
        ...entry,
        scenarioCount: entry.scenarioCount + 1,
      }
    }
  }

  const sortedEntries = catalogEntries.toSorted(
    (a, b) => a.dir.localeCompare(b.dir) || a.name.localeCompare(b.name),
  )
  const catalog = {
    version: 1 as const,
    root: options.root,
    pattern: options.pattern,
    machines: sortedEntries,
    scenarioErrors,
  }
  const cache = new Map<string, Promise<ExplorerMachine>>()

  return {
    catalog,
    machine(key: string): Promise<ExplorerMachine> {
      const entry = sortedEntries.find((item) => item.key === key)

      if (!entry)
        return Promise.reject(new Error(`Unknown machine key: ${key}`))

      if (entry.error)
        return Promise.reject(
          new Error(
            `Machine ${key} could not be loaded: ${entry.error.message}`,
          ),
        )
      const cached = cache.get(key)

      if (cached) return cached
      const graph = graphByKey.get(key)!
      const definitions = definitionsByKey.get(key) ?? []
      const task = Promise.all(
        definitions.map(async (definition) => ({
          file: scenarioFileByDefinition.get(definition) ?? entry.file,
          recording: await definition.record(),
        })),
      ).then((recordings) =>
        buildExplorerMachine(entry, graph, recordings, options.config),
      )

      cache.set(key, task)

      return task
    },
    source(key: string) {
      return sourceByKey.get(key)
    },
    locate(key: string) {
      const entry = sortedEntries.find((item) => item.key === key)

      return entry
        ? {
            file: entry.error?.file ?? entry.file,
            line: entry.error?.file ? (entry.error.line ?? 1) : entry.line,
          }
        : undefined
    },
  }
}
