import {
  persistTaskCheckpoint,
  readTaskCheckpoint,
} from "../src/client/checkpoint.js"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { createActor, restoreActor } from "@relayweave/statecharts"
import type { Actor, Snapshot, Subscription } from "@relayweave/statecharts"
import {
  createTaskMachine,
  selectTasks,
  taskRestoreOptions,
} from "../src/app.js"
import type { AppContext, AppEvent, TaskApi } from "../src/app.js"
import { createApi } from "../src/server/api.js"
import { createStore } from "../src/server/store.js"
import { receiptSchema, workspaceSchema } from "../src/shared/contracts.js"
import type { Operation, View } from "../src/shared/contracts.js"
import { makeOperation } from "../src/client/api.js"

type AppActor = Actor<AppContext, AppEvent, { view: View }>
type AppSnapshot = Snapshot<AppContext, unknown, unknown, AppEvent>
const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.()
})

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "taskdesk-actor-"))
  const store = createStore({
    path: join(directory, "tasks.sqlite"),
    now: () => new Date("2026-11-15T12:00:00.000Z"),
  })

  cleanups.push(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const app = createApi({ store })
  const api: TaskApi = {
    async load() {
      return workspaceSchema.parse(
        await (await app.request("/api/workspace")).json(),
      )
    },
    async commit(operation) {
      const response = await app.request("/api/commands", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": operation.operationId,
        },
        body: JSON.stringify(operation),
      })
      const body: unknown = await response.json()

      if (!response.ok) throw new Error(JSON.stringify(body))

      return receiptSchema.parse(body)
    },
  }

  return { store, api }
}

function until(actor: AppActor, state: string): Promise<AppSnapshot> {
  const result = Promise.withResolvers<AppSnapshot>()
  let subscription: Subscription | undefined
  let settled = false

  subscription = actor.subscribe({
    next(snapshot) {
      if (snapshot.value === state) {
        settled = true
        result.resolve(snapshot)
        subscription?.unsubscribe()
      }
    },
    error: result.reject,
  })

  if (settled) subscription.unsubscribe()

  return result.promise
}

function newTask(title: string): Operation {
  return makeOperation({
    type: "task.create",
    task: {
      id: crypto.randomUUID(),
      title,
      description: "",
      projectId: "inbox",
      dueDate: "2026-11-15",
      priority: 2,
      labels: ["focus"],
    },
  })
}

it("retains one pending write through navigation and rejects double-submit without restarting work", async () => {
  const { store, api } = fixture()
  const delivered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let calls = 0
  const machine = createTaskMachine({
    ...api,
    async commit(operation, signal) {
      calls++
      const receipt = await api.commit(operation, signal)

      delivered.resolve()
      await release.promise

      return receipt
    },
  })
  const actor = createActor(machine, { input: { view: "today" } }).start()

  cleanups.push(() => actor.stop())
  await until(actor, "ready")
  const operation = newTask("One write")

  actor.send({ type: "COMMIT", operation })
  await delivered.promise
  actor.send({ type: "NAVIGATE", view: "completed" })
  actor.send({ type: "SEARCH", query: "One write" })
  actor.send({ type: "COMMIT", operation: newTask("Must not be submitted") })
  expect(actor.getSnapshot().context.pending).toEqual(operation)
  const ready = until(actor, "ready")

  release.resolve()
  await ready
  expect(calls).toBe(1)
  expect(actor.getSnapshot().context.view).toBe("completed")
  expect(actor.getSnapshot().context.search).toBe("One write")
  expect(
    store.workspace().tasks.filter((task) => task.title === "One write"),
  ).toHaveLength(1)
  expect(
    store
      .workspace()
      .tasks.some((task) => task.title === "Must not be submitted"),
  ).toBe(false)
})

it("resumes an actual pending execution checkpoint after a committed but unacknowledged SQLite write", async () => {
  const { store, api } = fixture()
  const committed = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const machine = createTaskMachine({
    ...api,
    async commit(operation, signal) {
      const receipt = await api.commit(operation, signal)

      committed.resolve()
      await release.promise

      return receipt
    },
  })
  const original = createActor(machine, { input: { view: "today" } }).start()

  cleanups.push(() => original.stop())
  let savedText = ""
  const storage = {
    getItem() {
      return savedText || null
    },
    setItem(_key: string, value: string) {
      savedText = value
    },
    removeItem() {
      savedText = ""
    },
  }
  const journal = original.subscribe(() =>
    persistTaskCheckpoint(original, { sessionStorage: storage }),
  )

  cleanups.push(() => journal.unsubscribe())
  await until(original, "ready")
  original.send({ type: "COMMIT", operation: newTask("Recover this change") })
  await committed.promise
  const other = createActor(createTaskMachine(api), {
    input: { view: "today" },
  }).start()

  cleanups.push(() => other.stop())
  let otherText = ""
  const otherTab = {
    sessionStorage: {
      getItem() {
        return otherText || null
      },
      setItem(_key: string, value: string) {
        otherText = value
      },
      removeItem() {
        otherText = ""
      },
    },
  }
  const otherJournal = other.subscribe(() =>
    persistTaskCheckpoint(other, otherTab),
  )

  cleanups.push(() => otherJournal.unsubscribe())
  await until(other, "ready")
  other.send({ type: "NAVIGATE", view: "completed" })
  original.stop()
  const saved = readTaskCheckpoint({ sessionStorage: storage })

  expect(saved).toMatchObject({ state: { status: "active" } })
  const resumed = restoreActor(
    createTaskMachine(api),
    taskRestoreOptions(saved),
  )

  cleanups.push(() => resumed.stop())
  const ready = until(resumed, "ready")

  resumed.start()
  await ready
  release.resolve()
  expect(resumed.getSnapshot().context.pending).toBeNull()
  expect(store.workspace().revision).toBe(1)
  expect(
    store
      .workspace()
      .tasks.filter((task) => task.title === "Recover this change"),
  ).toHaveLength(1)
  expect(original.getSnapshot().status).toBe("stopped")
})

it("keeps a conflicted operation for retry and explicitly refreshes newer server state", async () => {
  const { store, api } = fixture()
  const actor = createActor(createTaskMachine(api), {
    input: { view: "today" },
  }).start()

  cleanups.push(() => actor.stop())
  await until(actor, "ready")
  const task = store.workspace().tasks[0]!

  store.execute(
    makeOperation({
      type: "task.complete",
      taskId: task.id,
      expectedVersion: task.version,
      completed: true,
    }),
  )
  const operation = makeOperation({
    type: "task.delete",
    taskId: task.id,
    expectedVersion: task.version,
  })
  const failed = until(actor, "saveError")

  actor.send({ type: "COMMIT", operation })
  await failed
  expect(actor.getSnapshot().context.pending).toEqual(operation)
  expect(actor.getSnapshot().context.error).toContain("version conflict")
  const ready = until(actor, "ready")

  actor.send({ type: "REFRESH" })
  await ready
  expect(actor.getSnapshot().context.pending).toBeNull()
  expect(
    actor
      .getSnapshot()
      .context.workspace.tasks.find((item) => item.id === task.id)?.completedAt,
  ).toBe("2026-11-15T12:00:00.000Z")
})

it("includes overdue tasks in Today and searches unscheduled tasks globally", async () => {
  const { api } = fixture()
  const actor = createActor(createTaskMachine(api), {
    input: { view: "today" },
  }).start()

  cleanups.push(() => actor.stop())
  await until(actor, "ready")
  expect(
    selectTasks(actor.getSnapshot().context, "2026-11-15").map(
      (task) => task.id,
    ),
  ).toEqual(["review-roadmap", "send-proposal", "water-plants"])
  actor.send({ type: "SEARCH", query: "Make this list" })
  expect(
    selectTasks(actor.getSnapshot().context, "2026-11-15").map(
      (task) => task.id,
    ),
  ).toEqual(["organize-inbox"])
})
