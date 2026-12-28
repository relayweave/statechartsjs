import { QueryClient } from "@tanstack/query-core"
import { runReview } from "./flow.js"
import { runHttpPilot } from "./http-pilot.js"
import { formatPilotReport } from "./report.js"

const client = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
})

try {
  console.log("Review flow")
  console.log(`  custom service  ${await runReview("custom")}`)
  console.log(`  Query service   ${await runReview("query", client)}`)
  console.log(
    `  Query cache     ${String(client.getQueryData(["review", "42"]))}`,
  )
  console.log()
  console.log(formatPilotReport(await runHttpPilot("custom")))
  console.log()
  console.log(formatPilotReport(await runHttpPilot("query", client)))
} finally {
  client.clear()
}
