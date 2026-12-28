import { QueryClient } from "@tanstack/query-core"
import { expect, it } from "vitest"
import { ApiError, createApiClient } from "../src/api-client.js"
import { startPilotApi } from "../src/api-server.js"
import { runHttpPilot } from "../src/http-pilot.js"

it.each(["custom", "query"] as const)(
  "recovers the %s flow after the server committed but before acknowledgement",
  async (provider) => {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })

    try {
      const result = await runHttpPilot(provider, client)

      expect(result.validation).toEqual({
        state: "editing",
        message: "A title and valid email are required",
        requests: 0,
      })
      expect(result.failure).toContain("Temporary save failure")
      expect(result.states).toEqual([
        "editing",
        "editing",
        "editing",
        "review",
        "saving",
        "error",
        "saving",
        "away",
        "restored:saving",
        "restored:saved",
      ])
      expect(result.receipt).toEqual({
        operationId: `pilot-${provider}`,
        title: "API-backed draft",
        email: "owner@example.com",
        receipt: "receipt-1",
      })
      expect(result.attempts).toBe(2)
      expect(result.commits).toBe(1)
      expect(result.requests).toBe(3)
      expect(result.navigation).toEqual({ state: "away", receipt: null })
      expect(result.lateDelivery).toBe(
        provider === "query" ? "fulfilled" : "rejected",
      )
      expect(result.terminalCheckpoint).toBe("done")
    } finally {
      client.clear()
    }
  },
)

it("deduplicates concurrent HTTP retries and rejects reusing a key for changed data", async () => {
  const server = await startPilotApi({ holdFirstAcknowledgement: true })
  const api = createApiClient(server.url)
  const command = {
    operationId: "concurrent-save",
    title: "One commit",
    email: "owner@example.com",
  }
  const pending = api.save(command)

  try {
    const committed = await server.committed

    expect(await api.reconcile("not-saved")).toBeNull()
    expect(await api.save(command)).toEqual(committed)
    await expect(
      api.save({ ...command, title: "Different draft" }),
    ).rejects.toMatchObject({ name: "ApiError", status: 409 })
    expect(await api.reconcile(command.operationId)).toEqual(committed)
    expect(server.commits).toBe(1)
    server.releaseAcknowledgement()
    expect(await pending).toEqual(committed)
  } finally {
    server.releaseAcknowledgement()
    await pending.catch((error: unknown) => {
      if (!(error instanceof ApiError)) throw error
    })
    await server.close()
  }
})
