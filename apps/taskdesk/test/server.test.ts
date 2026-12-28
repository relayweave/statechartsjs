import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createApi } from "../src/server/api.js"
import { createStore } from "../src/server/store.js"
import type { Operation } from "../src/shared/contracts.js"

const directories: string[] = []

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "taskdesk-"))

  directories.push(directory)
  const path = join(directory, "tasks.sqlite")
  const store = createStore({
    path,
    now: () => new Date("2026-11-15T12:00:00.000Z"),
  })

  return { path, store, api: createApi({ store }) }
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true })
})

function op(id: string, command: Operation["command"]): Operation {
  return { operationId: id, command }
}

async function send(
  api: ReturnType<typeof createApi>,
  operation: Operation,
  headers: Record<string, string> = {},
) {
  return api.request("/api/commands", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": operation.operationId,
      ...headers,
    },
    body: JSON.stringify(operation),
  })
}

describe("taskdesk SQLite API", () => {
  it("creates, edits, completes and deletes tasks and moves project tasks to Inbox", async () => {
    const { api, store } = fixture()

    expect(store.workspace().tasks.length).toBeGreaterThan(0)
    const createProject = op("00000000-0000-4000-8000-000000000001", {
      type: "project.create",
      project: { id: "launch", name: "Launch", color: "green" },
    })

    expect((await send(api, createProject)).status).toBe(200)
    const createTask = op("00000000-0000-4000-8000-000000000002", {
      type: "task.create",
      task: {
        id: "draft",
        title: "Draft launch plan",
        description: "",
        projectId: "launch",
        dueDate: "2026-11-16",
        priority: 1,
        labels: ["planning"],
      },
    })
    const taskReceipt = (await (await send(api, createTask)).json()) as {
      workspace: { tasks: Array<{ id: string; version: number }> }
    }
    const initial = taskReceipt.workspace.tasks.find(
      (task) => task.id === "draft",
    )!
    const update = op("00000000-0000-4000-8000-000000000003", {
      type: "task.update",
      taskId: "draft",
      expectedVersion: initial.version,
      changes: {
        title: "Finalize launch plan",
        description: "Ready for review",
        projectId: "launch",
        dueDate: "2026-11-16",
        priority: 2,
        labels: ["planning", "review"],
      },
    })

    expect((await send(api, update)).status).toBe(200)
    expect(
      (
        await send(
          api,
          op("00000000-0000-4000-8000-000000000004", {
            type: "task.complete",
            taskId: "draft",
            expectedVersion: 2,
            completed: true,
          }),
        )
      ).status,
    ).toBe(200)
    expect(
      (
        await send(
          api,
          op("00000000-0000-4000-8000-000000000005", {
            type: "project.delete",
            projectId: "launch",
          }),
        )
      ).status,
    ).toBe(200)
    const moved = store.workspace().tasks.find((task) => task.id === "draft")!

    expect(moved).toMatchObject({
      projectId: "inbox",
      completedAt: "2026-11-15T12:00:00.000Z",
      version: 4,
    })
    expect(
      store.workspace().projects.some((project) => project.id === "launch"),
    ).toBe(false)
    expect(
      (
        await send(
          api,
          op("00000000-0000-4000-8000-000000000006", {
            type: "task.delete",
            taskId: "draft",
            expectedVersion: 4,
          }),
        )
      ).status,
    ).toBe(200)
    store.close()
  })

  it("deduplicates concurrent operations, rejects key reuse and protects versions", async () => {
    const { api, store } = fixture()
    const task = store.workspace().tasks[0]!
    const command = op("10000000-0000-4000-8000-000000000001", {
      type: "task.update",
      taskId: task.id,
      expectedVersion: task.version,
      changes: {
        title: "Updated once",
        description: task.description,
        projectId: task.projectId,
        dueDate: task.dueDate,
        priority: task.priority,
        labels: task.labels,
      },
    })
    const responses = await Promise.all([
      send(api, command),
      send(api, command),
    ])

    expect(responses.map((response) => response.status)).toEqual([200, 200])
    expect(store.workspace().revision).toBe(1)
    const changed = op(command.operationId, {
      type: "task.delete",
      taskId: task.id,
      expectedVersion: task.version,
    })

    expect((await send(api, changed)).status).toBe(409)
    const stale = op("10000000-0000-4000-8000-000000000002", {
      type: "task.complete",
      taskId: task.id,
      expectedVersion: task.version,
      completed: true,
    })

    expect((await send(api, stale)).status).toBe(409)
    store.close()
  })

  it("validates input and origin, then preserves workspace and receipts across restart", async () => {
    const { api, store, path } = fixture()

    expect(
      (
        await api.request("/api/commands", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "x",
          },
          body: "{",
        })
      ).status,
    ).toBe(400)
    const operation = op("20000000-0000-4000-8000-000000000001", {
      type: "project.create",
      project: { id: "saved", name: "Saved", color: "amber" },
    })

    expect(
      (await send(api, operation, { origin: "https://foreign.example" }))
        .status,
    ).toBe(409)
    expect(
      (
        await api.request("/api/commands", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": operation.operationId,
          },
          body: JSON.stringify({
            operationId: operation.operationId,
            command: { type: "not-real" },
          }),
        })
      ).status,
    ).toBe(400)
    expect((await send(api, operation)).status).toBe(200)
    store.close()
    const reopened = createStore({
      path,
      now: () => new Date("2026-11-16T00:00:00.000Z"),
    })
    const reopenedApi = createApi({ store: reopened })

    expect(
      (await reopenedApi.request(`/api/operations/${operation.operationId}`))
        .status,
    ).toBe(200)
    const retry = await send(reopenedApi, operation)
    const receipt = (await retry.json()) as {
      workspace: { projects: Array<{ id: string }> }
    }

    expect(
      receipt.workspace.projects.some((project) => project.id === "saved"),
    ).toBe(true)
    expect((await reopenedApi.request("/api/workspace")).status).toBe(200)
    reopened.close()
  })
})
