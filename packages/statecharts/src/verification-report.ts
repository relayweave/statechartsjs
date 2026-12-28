import { parseGraph } from "./graph.js"
import { jsonValue } from "./json.js"
import { isRecord } from "./validation.js"
import type { EventObject } from "./types.js"
import type {
  VerificationFrame,
  VerificationInspection,
  VerificationReport,
  VerificationService,
  VerificationStep,
} from "./verification-types.js"

function invalid(path: string, message: string): never {
  throw new TypeError(`${path}: ${message}`)
}

function record(
  value: unknown,
  path: string,
  allowed: readonly string[],
): Record<string, unknown> {
  if (!isRecord(value)) invalid(path, "expected an object")

  for (const key of Object.keys(value))
    if (!allowed.includes(key)) invalid(`${path}.${key}`, "unsupported field")

  return value
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim())
    invalid(path, "expected nonempty text")

  return value
}

function integer(value: unknown, path: string, minimum = 0): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum
  )
    invalid(path, `expected a safe integer >= ${minimum}`)

  return value
}

function finite(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    invalid(path, "expected finite nonnegative milliseconds")

  return value
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") invalid(path, "expected boolean")

  return value
}

function list<T>(
  value: unknown,
  path: string,
  parse: (item: unknown, path: string) => T,
): T[] {
  if (!Array.isArray(value)) invalid(path, "expected an array")

  return value.map((item: unknown, index: number) =>
    parse(item, `${path}[${index}]`),
  )
}

function event(value: unknown, path: string): EventObject {
  if (!isRecord(value)) invalid(path, "expected an object event")
  text(value.type, `${path}.type`)

  return { ...value, type: String(value.type) }
}

function parseStep(value: unknown, path: string): VerificationStep {
  if (!isRecord(value)) invalid(path, "expected an operation")

  if (value.type === "event") {
    record(value, path, ["type", "event"])

    return { type: "event", event: event(value.event, `${path}.event`) }
  }

  if (value.type === "timer") {
    record(value, path, ["type", "delay"])

    return { type: "timer", delay: finite(value.delay, `${path}.delay`) }
  }

  if (value.type === "stop") {
    record(value, path, ["type"])

    return { type: "stop" }
  }

  if (
    value.type === "resolve" ||
    value.type === "reject" ||
    value.type === "emit" ||
    value.type === "error"
  ) {
    record(value, path, ["type", "service", "outcome", "value"])

    return {
      type: value.type,
      service: integer(value.service, `${path}.service`),
      outcome: integer(value.outcome, `${path}.outcome`),
      ...(Object.hasOwn(value, "value")
        ? { value: jsonValue(value.value, `${path}.value`) }
        : {}),
    }
  }

  return invalid(`${path}.type`, "unsupported verification operation")
}

function service(value: unknown, path: string): VerificationService {
  const item = record(value, path, [
    "id",
    "invocationId",
    "nodeId",
    "kind",
    "aborted",
    "settled",
    "disposals",
    "input",
  ])

  if (item.kind !== "promise" && item.kind !== "callback")
    invalid(`${path}.kind`, "expected promise or callback")

  return {
    id: integer(item.id, `${path}.id`),
    invocationId: text(item.invocationId, `${path}.invocationId`),
    nodeId: text(item.nodeId, `${path}.nodeId`),
    kind: item.kind,
    aborted: boolean(item.aborted, `${path}.aborted`),
    settled: boolean(item.settled, `${path}.settled`),
    disposals: integer(item.disposals, `${path}.disposals`),
    ...(Object.hasOwn(item, "input")
      ? { input: jsonValue(item.input, `${path}.input`) }
      : {}),
  }
}

function inspection(value: unknown, path: string): VerificationInspection {
  const item = record(value, path, [
    "type",
    "nodeId",
    "transitionId",
    "invocationId",
    "result",
    "event",
  ])

  return {
    type: text(item.type, `${path}.type`),
    ...(item.nodeId === undefined
      ? {}
      : { nodeId: text(item.nodeId, `${path}.nodeId`) }),
    ...(item.transitionId === undefined
      ? {}
      : { transitionId: text(item.transitionId, `${path}.transitionId`) }),
    ...(item.invocationId === undefined
      ? {}
      : { invocationId: text(item.invocationId, `${path}.invocationId`) }),
    ...(item.result === undefined
      ? {}
      : { result: boolean(item.result, `${path}.result`) }),
    ...(Object.hasOwn(item, "event")
      ? { event: jsonValue(item.event, `${path}.event`) }
      : {}),
  }
}

function parseFrame(value: unknown, path: string): VerificationFrame {
  const item = record(value, path, [
    "index",
    "step",
    "time",
    "snapshot",
    "services",
    "inspections",
  ])
  const snapshot = record(item.snapshot, `${path}.snapshot`, [
    "value",
    "context",
    "status",
    "active",
    "output",
    "error",
  ])

  if (
    snapshot.status !== "active" &&
    snapshot.status !== "done" &&
    snapshot.status !== "stopped" &&
    snapshot.status !== "error"
  )
    invalid(`${path}.snapshot.status`, "invalid actor status")

  return {
    index: integer(item.index, `${path}.index`),
    step: item.step === null ? null : parseStep(item.step, `${path}.step`),
    time: finite(item.time, `${path}.time`),
    snapshot: {
      value: jsonValue(snapshot.value, `${path}.snapshot.value`),
      context: jsonValue(snapshot.context, `${path}.snapshot.context`),
      status: snapshot.status,
      active: list(snapshot.active, `${path}.snapshot.active`, text),
      ...(Object.hasOwn(snapshot, "output")
        ? { output: jsonValue(snapshot.output, `${path}.snapshot.output`) }
        : {}),
      ...(Object.hasOwn(snapshot, "error")
        ? { error: jsonValue(snapshot.error, `${path}.snapshot.error`) }
        : {}),
    },
    services: list(item.services, `${path}.services`, service),
    inspections: list(item.inspections, `${path}.inspections`, inspection),
  }
}

/** Validates a data artifact only. No closures, imports, events or writes are executed. */
export function parseVerificationReport(input: unknown): VerificationReport {
  if (typeof input === "string") {
    if (input.length > 4 * 1024 * 1024)
      invalid("verification", "report exceeds 4 MiB")
    input = JSON.parse(input) as unknown
  }

  const data = jsonValue(input, "verification")
  const item = record(data, "verification", [
    "version",
    "name",
    "graph",
    "status",
    "explored",
    "scope",
    "checked",
    "reason",
    "counterexample",
  ])

  if (item.version !== 1) invalid("verification.version", "expected version 1")

  if (
    item.status !== "bounded" &&
    item.status !== "violated" &&
    item.status !== "incomplete"
  )
    invalid("verification.status", "expected bounded, violated or incomplete")
  const graph = parseGraph(item.graph)
  const scope = record(item.scope, "verification.scope", [
    "depth",
    "executions",
    "inputs",
    "events",
    "services",
    "timers",
    "stop",
  ])
  const result: VerificationReport = {
    version: 1,
    name: text(item.name, "verification.name"),
    graph,
    status: item.status,
    explored: integer(item.explored, "verification.explored"),
    scope: {
      depth: integer(scope.depth, "verification.scope.depth"),
      executions: integer(scope.executions, "verification.scope.executions", 1),
      inputs: integer(scope.inputs, "verification.scope.inputs", 1),
      events: list(scope.events, "verification.scope.events", event),
      services: integer(scope.services, "verification.scope.services"),
      timers: boolean(scope.timers, "verification.scope.timers"),
      stop: boolean(scope.stop, "verification.scope.stop"),
    },
    checked: list(item.checked, "verification.checked", text),
    ...(item.reason === undefined
      ? {}
      : { reason: text(item.reason, "verification.reason") }),
    ...(item.counterexample === undefined
      ? {}
      : {
          counterexample: (() => {
            const example = record(
              item.counterexample,
              "verification.counterexample",
              ["rule", "inputIndex", "input", "frames"],
            )

            return {
              rule: text(example.rule, "verification.counterexample.rule"),
              inputIndex: integer(
                example.inputIndex,
                "verification.counterexample.inputIndex",
              ),
              ...(Object.hasOwn(example, "input")
                ? {
                    input: jsonValue(
                      example.input,
                      "verification.counterexample.input",
                    ),
                  }
                : {}),
              frames: list(
                example.frames,
                "verification.counterexample.frames",
                parseFrame,
              ),
            }
          })(),
        }),
  }

  if (result.explored > result.scope.executions)
    invalid("verification.explored", "exceeds the execution budget")

  if (result.status === "incomplete" && !result.reason)
    invalid("verification.reason", "incomplete checks require a reason")

  if (
    result.status !== "incomplete" &&
    (result.explored === 0 || result.checked.length === 0)
  )
    invalid(
      "verification.checked",
      "completed checks must explore a prefix and evaluate a requirement",
    )

  if ((result.status === "violated") !== (result.counterexample !== undefined))
    invalid("verification.counterexample", "required only for a violated check")

  if (result.counterexample) {
    const { inputIndex, frames } = result.counterexample

    if (inputIndex >= result.scope.inputs)
      invalid(
        "verification.counterexample.inputIndex",
        "outside input examples",
      )

    if (frames.length === 0)
      invalid(
        "verification.counterexample.frames",
        "expected the initial frame",
      )
    const nodes = new Set(graph.nodes.map((node) => node.id))
    let index = 0
    let time = 0

    for (const [position, current] of frames.entries()) {
      const path = `verification.counterexample.frames[${position}]`

      if (
        current.index < index ||
        current.index > index + 1 ||
        current.index > result.scope.depth ||
        (position === 0 && current.index !== 0)
      )
        invalid(
          `${path}.index`,
          "expected consecutive operation indices within the declared depth",
        )

      if ((current.index === 0) !== (current.step === null))
        invalid(`${path}.step`, "only startup frames have a null operation")

      if (current.time < time)
        invalid(`${path}.time`, "time cannot move backwards")

      for (const id of current.snapshot.active)
        if (!nodes.has(id))
          invalid(`${path}.snapshot.active`, `unknown graph state ${id}`)
      index = current.index
      time = current.time
    }
  }

  return result
}

function stepText(step: VerificationStep | null): string {
  if (!step) return "Initial settled snapshot"

  if (step.type === "event") return JSON.stringify(step.event)

  if (step.type === "timer")
    return `Advance ${step.delay} ms to the next timer callback`

  if (step.type === "stop") return "Stop actor"

  return `${step.type} service #${step.service}, outcome ${step.outcome}${step.value === undefined ? "" : `: ${JSON.stringify(step.value)}`}`
}

export function formatVerificationReport(report: VerificationReport): string {
  const label =
    report.status === "bounded"
      ? "NO VIOLATION WITHIN BOUNDS"
      : report.status.toUpperCase()
  const lines = [
    `${label}: ${report.name}`,
    `Explored ${report.explored} trace prefixes; depth <= ${report.scope.depth}; execution budget ${report.scope.executions}.`,
    `Scope: ${report.scope.inputs} inputs, ${report.scope.events.length} event examples, ${report.scope.services} controlled service sources; timers ${report.scope.timers ? "included" : "excluded"}; stop ${report.scope.stop ? "included" : "excluded"}.`,
    "Imperative actions suppressed; services replaced. Guards, reducers and check modules are trusted code. No unbounded or liveness proof.",
  ]

  if (report.reason) lines.push(report.reason)

  if (report.counterexample) {
    lines.push(
      `Requirement: ${report.counterexample.rule}`,
      `Input example: ${report.counterexample.inputIndex}`,
    )

    for (const frame of report.counterexample.frames)
      lines.push(
        `${frame.index}. ${stepText(frame.step)} -> ${JSON.stringify(frame.snapshot.value)} (${frame.snapshot.status})`,
        `   context: ${JSON.stringify(frame.snapshot.context)}`,
      )
  }

  return lines.join("\n")
}
