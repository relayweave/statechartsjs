import { parseGraph, type GraphModel } from "@relayweave/statecharts"
import type {
  ExplorerCatalog,
  ExplorerMachine,
  ExplorerViewState,
  LayerState,
  TokenStyle,
} from "./types.js"
import { defaultViewState } from "./types.js"

function object(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(`${path}: expected object`)

  return value as Record<string, unknown>
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string") throw new TypeError(`${path}: expected string`)

  return value
}

function number(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new TypeError(`${path}: expected finite number`)

  return value
}

function array(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${path}: expected array`)

  return value
}

function json(value: unknown, path: string): void {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return

  if (typeof value === "number" && Number.isFinite(value)) return

  if (Array.isArray(value)) {
    value.forEach((item, index) => json(item, `${path}[${index}]`))

    return
  }

  if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value))
      json(item, `${path}.${key}`)

    return
  }

  throw new TypeError(`${path}: expected JSON value`)
}

function tone(value: unknown, path: string): void {
  if (value !== "success" && value !== "failure" && value !== "neutral")
    throw new TypeError(`${path}: invalid ending tone`)
}

function validateEntry(value: unknown, path: string): void {
  const entry = object(value, path)

  for (const key of ["key", "name", "file", "dir"])
    text(entry[key], `${path}.${key}`)

  for (const key of ["line", "stateCount", "scenarioCount"])
    number(entry[key], `${path}.${key}`)

  if (entry.error !== undefined) {
    const error = object(entry.error, `${path}.error`)

    text(error.message, `${path}.error.message`)

    if (error.file !== undefined) text(error.file, `${path}.error.file`)

    if (error.line !== undefined) number(error.line, `${path}.error.line`)
  }
}

export function parseExplorerCatalog(value: unknown): ExplorerCatalog {
  const catalog = object(value, "catalog")

  if (catalog.version !== 1) throw new TypeError("catalog.version: expected 1")
  text(catalog.root, "catalog.root")
  text(catalog.pattern, "catalog.pattern")
  const machines = array(catalog.machines, "catalog.machines")

  machines.forEach((entry, index) =>
    validateEntry(entry, `catalog.machines[${index}]`),
  )
  const scenarioErrors = array(catalog.scenarioErrors, "catalog.scenarioErrors")

  scenarioErrors.forEach((item, index) => {
    const error = object(item, `catalog.scenarioErrors[${index}]`)

    text(error.file, `catalog.scenarioErrors[${index}].file`)
    text(error.message, `catalog.scenarioErrors[${index}].message`)
  })

  return catalog as unknown as ExplorerCatalog
}

function stringArray(value: unknown, path: string): void {
  array(value, path).forEach((item, index) => text(item, `${path}[${index}]`))
}

function validateReference(value: unknown, path: string): void {
  const reference = object(value, path)

  text(reference.id, `${path}.id`)
  text(reference.name, `${path}.name`)
  number(reference.steps, `${path}.steps`)
  number(reference.virtualMs, `${path}.virtualMs`)
}

function validateScenario(value: unknown, path: string): void {
  const scenario = object(value, path)

  text(scenario.id, `${path}.id`)
  text(scenario.name, `${path}.name`)
  text(scenario.file, `${path}.file`)

  if (scenario.status !== "recorded" && scenario.status !== "failed")
    throw new TypeError(`${path}.status: invalid scenario status`)

  if (scenario.error !== undefined) text(scenario.error, `${path}.error`)
  const steps = array(scenario.steps, `${path}.steps`)

  steps.forEach((raw, index) => {
    const stepPath = `${path}.steps[${index}]`
    const step = object(raw, stepPath)

    number(step.index, `${stepPath}.index`)

    if (
      !["start", "event", "service", "timer", "stop"].includes(
        String(step.kind),
      )
    )
      throw new TypeError(`${stepPath}.kind: invalid step kind`)
    text(step.label, `${stepPath}.label`)

    if (typeof step.disruption !== "boolean")
      throw new TypeError(`${stepPath}.disruption: expected boolean`)

    if (step.ignored !== undefined && typeof step.ignored !== "boolean")
      throw new TypeError(`${stepPath}.ignored: expected boolean`)
    stringArray(step.active, `${stepPath}.active`)
    stringArray(step.edgeIds, `${stepPath}.edgeIds`)

    if (!["active", "done", "stopped", "error"].includes(String(step.status)))
      throw new TypeError(`${stepPath}.status: invalid status`)
    number(step.time, `${stepPath}.time`)
    json(step.context, `${stepPath}.context`)

    if (step.event !== undefined) json(step.event, `${stepPath}.event`)
  })
  number(scenario.virtualMs, `${path}.virtualMs`)
  stringArray(scenario.edgeIds, `${path}.edgeIds`)
  stringArray(scenario.covers, `${path}.covers`)
}

export function parseExplorerMachine(value: unknown): ExplorerMachine {
  const machine = object(value, "machine")

  if (machine.version !== 1) throw new TypeError("machine.version: expected 1")
  validateEntry(machine.entry, "machine.entry")
  let graph: GraphModel

  try {
    graph = parseGraph(machine.graph)
  } catch (error) {
    throw new TypeError(
      `machine.graph: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }

  const analysis = object(machine.analysis, "machine.analysis")

  if (analysis.version !== 1)
    throw new TypeError("machine.analysis.version: expected 1")
  stringArray(analysis.initialStateIds, "machine.analysis.initialStateIds")
  array(analysis.endings, "machine.analysis.endings").forEach((raw, index) => {
    const path = `machine.analysis.endings[${index}]`
    const item = object(raw, path)

    text(item.id, `${path}.id`)
    text(item.label, `${path}.label`)
    tone(item.tone, `${path}.tone`)
  })
  array(analysis.paths, "machine.analysis.paths").forEach((raw, index) => {
    const path = `machine.analysis.paths[${index}]`
    const item = object(raw, path)

    for (const key of ["id", "name", "ending", "endingLabel"])
      text(item[key], `${path}.${key}`)
    tone(item.endingTone, `${path}.endingTone`)
    stringArray(item.nodeIds, `${path}.nodeIds`)
    stringArray(item.edgeIds, `${path}.edgeIds`)
    array(item.transitions, `${path}.transitions`).forEach(
      (transitionValue, transitionIndex) => {
        const transitionPath = `${path}.transitions[${transitionIndex}]`
        const transition = object(transitionValue, transitionPath)

        text(transition.edgeId, `${transitionPath}.edgeId`)
        stringArray(transition.exits, `${transitionPath}.exits`)
        stringArray(transition.enters, `${transitionPath}.enters`)
      },
    )
    array(item.route, `${path}.route`).forEach((chip, chipIndex) => {
      const chipPath = `${path}.route[${chipIndex}]`
      const routeChip = object(chip, chipPath)

      text(routeChip.label, `${chipPath}.label`)

      if (routeChip.stateId !== undefined)
        text(routeChip.stateId, `${chipPath}.stateId`)

      if (
        !["default", "disruption", "final", "elided"].includes(
          String(routeChip.tone),
        )
      )
        throw new TypeError(`${chipPath}.tone: invalid route tone`)
    })
    array(item.conditions, `${path}.conditions`).forEach(
      (condition, conditionIndex) => {
        const conditionPath = `${path}.conditions[${conditionIndex}]`
        const entry = object(condition, conditionPath)

        if (
          !["guard", "service", "event", "timer"].includes(String(entry.kind))
        )
          throw new TypeError(`${conditionPath}.kind: invalid condition kind`)
        text(entry.text, `${conditionPath}.text`)
        text(entry.edgeId, `${conditionPath}.edgeId`)
      },
    )
    array(item.scenarios, `${path}.scenarios`).forEach(
      (scenario, scenarioIndex) =>
        validateReference(scenario, `${path}.scenarios[${scenarioIndex}]`),
    )

    if (typeof item.mayRepeat !== "boolean")
      throw new TypeError(`${path}.mayRepeat: expected boolean`)
  })
  array(analysis.disruptions, "machine.analysis.disruptions").forEach(
    (raw, index) => {
      const path = `machine.analysis.disruptions[${index}]`
      const item = object(raw, path)

      for (const key of ["edgeId", "event", "from", "to", "why"])
        text(item[key], `${path}.${key}`)

      if (item.pathId !== undefined) text(item.pathId, `${path}.pathId`)
    },
  )
  array(analysis.detours, "machine.analysis.detours").forEach((raw, index) => {
    const path = `machine.analysis.detours[${index}]`
    const item = object(raw, path)

    for (const key of ["edgeId", "event", "from", "to"])
      text(item[key], `${path}.${key}`)

    if (typeof item.loops !== "boolean")
      throw new TypeError(`${path}.loops: expected boolean`)
  })
  const edgeKinds = object(analysis.edgeKinds, "machine.analysis.edgeKinds")

  for (const edge of graph.edges)
    if (
      !["normal", "disruption", "detour"].includes(String(edgeKinds[edge.id]))
    )
      throw new TypeError(
        `machine.analysis.edgeKinds.${edge.id}: invalid edge kind`,
      )
  const counts = object(analysis.counts, "machine.analysis.counts")

  for (const key of ["states", "endings", "guards", "disruptions"])
    number(counts[key], `machine.analysis.counts.${key}`)

  if (typeof analysis.truncated !== "boolean")
    throw new TypeError("machine.analysis.truncated: expected boolean")
  array(machine.scenarios, "machine.scenarios").forEach((scenario, index) =>
    validateScenario(scenario, `machine.scenarios[${index}]`),
  )

  return { ...machine, graph } as unknown as ExplorerMachine
}

function params(search: string): Map<string, string> {
  const result = new Map<string, string>()
  const raw = search.startsWith("?") ? search.slice(1) : search

  for (const part of raw.split("&")) {
    if (!part) continue
    const [key, ...rest] = part.split("=")

    try {
      result.set(
        decodeURIComponent(key!.replace(/\+/g, " ")),
        decodeURIComponent(rest.join("=").replace(/\+/g, " ")),
      )
    } catch {
      /* Ignore malformed query parameters. */
    }
  }

  return result
}

function validToken(value: string | undefined): string | undefined {
  return value ? value : undefined
}

export function parseViewState(search: string): ExplorerViewState {
  const query = params(search)
  const tabValue = query.get("tab")
  const tab =
    tabValue === "scenarios" ||
    tabValue === "disruptions" ||
    tabValue === "detours"
      ? tabValue
      : "paths"
  const layersValue = query.get("layers")
  const allLayers = ["guards", "disrupt", "detour", "parallel"]
  const specifiedLayers = layersValue?.split(",") ?? allLayers
  const active = new Set(
    layersValue === ""
      ? []
      : specifiedLayers.some((name) => allLayers.includes(name))
        ? specifiedLayers
        : allLayers,
  )
  const layers: LayerState = {
    guards: active.has("guards"),
    disruptions: active.has("disrupt"),
    detours: active.has("detour"),
    parallel: active.has("parallel"),
  }
  const stepText = query.get("step")
  const stepValue = stepText === null ? undefined : Number(stepText)
  const tokenValue = query.get("token")
  const token: TokenStyle | undefined =
    tokenValue === "dot" || tokenValue === "comet" || tokenValue === "chip"
      ? tokenValue
      : undefined
  const trailValue = query.get("trail")

  return {
    ...(validToken(query.get("machine"))
      ? { machine: validToken(query.get("machine")) }
      : {}),
    ...(validToken(query.get("path"))
      ? { path: validToken(query.get("path")) }
      : {}),
    ...(validToken(query.get("state"))
      ? { state: validToken(query.get("state")) }
      : {}),
    tab,
    layers,
    focus: query.get("focus") === "1",
    ...(validToken(query.get("scenario"))
      ? { scenario: validToken(query.get("scenario")) }
      : {}),
    ...(stepValue !== undefined &&
    Number.isSafeInteger(stepValue) &&
    stepValue >= 0
      ? { step: stepValue }
      : {}),
    ...(token ? { token } : {}),
    ...(trailValue === "1" || trailValue === "0"
      ? { trail: trailValue === "1" }
      : {}),
    ...(query.get("code") === "1" ? { code: true } : {}),
  }
}

export function formatViewState(state: ExplorerViewState): string {
  const values: [string, string][] = []

  for (const key of ["machine", "path", "state"] as const)
    if (state[key] !== undefined) values.push([key, state[key]!])
  values.push(["tab", state.tab])
  const layerNames = [
    state.layers.guards ? "guards" : "",
    state.layers.disruptions ? "disrupt" : "",
    state.layers.detours ? "detour" : "",
    state.layers.parallel ? "parallel" : "",
  ].filter(Boolean)

  values.push(
    ["layers", layerNames.join(",")],
    ["focus", state.focus ? "1" : "0"],
  )

  if (state.scenario !== undefined) values.push(["scenario", state.scenario])

  if (state.step !== undefined) values.push(["step", String(state.step)])

  if (state.token !== undefined) values.push(["token", state.token])

  if (state.trail !== undefined) values.push(["trail", state.trail ? "1" : "0"])

  if (state.code) values.push(["code", "1"])

  return `?${values.map(([key, value]) => (key === "layers" ? `layers=${value}` : `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)).join("&")}`
}

void defaultViewState
