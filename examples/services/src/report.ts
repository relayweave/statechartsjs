import type { runHttpPilot } from "./http-pilot.js"

export type PilotReport = Awaited<ReturnType<typeof runHttpPilot>>

const rows = (entries: readonly (readonly [string, string])[]): string => {
  const width = Math.max(...entries.map(([label]) => label.length))

  return entries
    .map(([label, value]) => `  ${label.padEnd(width)}  ${value}`)
    .join("\n")
}

/** One labelled line per fact the HTTP pilot observed, for a terminal. */
export function formatPilotReport(report: PilotReport): string {
  const { validation, navigation, receipt } = report

  return [
    `HTTP pilot (${report.provider} service)`,
    rows([
      [
        "validation",
        `"${validation.message}" (state ${String(validation.state)}, ${validation.requests} requests sent)`,
      ],
      ["first save", `failed: ${report.failure}`],
      ["states", report.states.join(" → ")],
      [
        "receipt",
        receipt
          ? `${receipt.receipt} for "${receipt.title}" (operation ${receipt.operationId})`
          : "none",
      ],
      ["server", `${report.requests} requests, ${report.commits} commit`],
      ["attempts", String(report.attempts)],
      [
        "after leaving",
        `state ${String(navigation.state)}, receipt ${navigation.receipt ?? "none"}`,
      ],
      ["late delivery", String(report.lateDelivery)],
      ["final checkpoint", report.terminalCheckpoint],
    ]),
  ].join("\n")
}
