import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { DatabaseSync } from "node:sqlite"
import {
  dayKey,
  shiftDay,
  operationSchema,
  workspaceSchema,
  type Operation,
  type Receipt,
  type Workspace,
  type Task,
  type Project,
  type TaskFields,
} from "../shared/contracts.js"

const iso = (date: Date) => date.toISOString()

export class StoreError extends Error {
  constructor(
    readonly status: 404 | 409,
    message: string,
  ) {
    super(message)
  }
}

export interface TaskdeskStore {
  workspace(): Workspace
  operation(operationId: string): Receipt | undefined
  execute(operation: Operation): Receipt
  close(): void
}

export function createStore({
  path,
  now = () => new Date(),
}: {
  path: string
  now?: () => Date
}): TaskdeskStore {
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)

  db.exec(
    "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, payload TEXT NOT NULL, committed_revision INTEGER NOT NULL);",
  )
  const seedDay = dayKey(now())
  const seed = db.prepare("SELECT revision FROM workspace WHERE id=1").get()

  if (!seed) {
    db.exec("BEGIN IMMEDIATE")

    try {
      db.prepare("INSERT INTO workspace (id,revision) VALUES (1,0)").run()
      const projects: Project[] = [
        { id: "inbox", name: "Inbox", color: "slate" },
        { id: "work", name: "Work", color: "blue" },
        { id: "personal", name: "Personal", color: "violet" },
        { id: "getting-started", name: "Getting started", color: "coral" },
      ]
      const putProject = db.prepare(
        "INSERT INTO projects (id,data) VALUES (?,?)",
      )

      for (const project of projects)
        putProject.run(project.id, JSON.stringify(project))
      const tasks: Array<
        TaskFields & {
          id: string
          projectId: string
          completed: boolean
          dateOffset: number
        }
      > = [
        {
          id: "review-roadmap",
          title: "Review product roadmap",
          description: "Align next quarter priorities with the team.",
          projectId: "work",
          dueDate: shiftDay(seedDay, -1),
          priority: 1,
          labels: ["planning"],
          completed: false,
          dateOffset: -2,
        },
        {
          id: "send-proposal",
          title: "Send project proposal",
          description: "Share the revised proposal with the client.",
          projectId: "work",
          dueDate: seedDay,
          priority: 2,
          labels: ["client"],
          completed: false,
          dateOffset: -1,
        },
        {
          id: "water-plants",
          title: "Water the plants",
          description: "",
          projectId: "personal",
          dueDate: seedDay,
          priority: 3,
          labels: ["home"],
          completed: false,
          dateOffset: 0,
        },
        {
          id: "book-train",
          title: "Book train tickets",
          description: "",
          projectId: "personal",
          dueDate: shiftDay(seedDay, 3),
          priority: 2,
          labels: ["travel"],
          completed: false,
          dateOffset: 0,
        },
        {
          id: "organize-inbox",
          title: "Make this list your own",
          description: "Add a task with the button or keyboard shortcut.",
          projectId: "getting-started",
          dueDate: null,
          priority: 4,
          labels: ["guide"],
          completed: false,
          dateOffset: 0,
        },
        {
          id: "welcome",
          title: "Welcome to Taskdesk",
          description: "Your tasks and projects are saved locally.",
          projectId: "inbox",
          dueDate: null,
          priority: 4,
          labels: ["guide"],
          completed: true,
          dateOffset: -3,
        },
      ]
      const putTask = db.prepare(
        "INSERT INTO tasks (id,project_id,data) VALUES (?,?,?)",
      )

      for (const item of tasks) {
        const created = iso(new Date(`${seedDay}T09:00:00.000Z`))
        const task: Task = {
          id: item.id,
          title: item.title,
          description: item.description,
          projectId: item.projectId,
          dueDate: item.dueDate,
          priority: item.priority,
          labels: item.labels,
          completedAt: item.completed
            ? iso(
                new Date(`${shiftDay(seedDay, item.dateOffset)}T09:00:00.000Z`),
              )
            : null,
          createdAt: created,
          updatedAt: created,
          version: 1,
        }

        putTask.run(task.id, task.projectId, JSON.stringify(task))
      }

      db.exec("COMMIT")
    } catch (error) {
      db.exec("ROLLBACK")
      db.close()

      throw error
    }
  }

  const workspace = (): Workspace =>
    workspaceSchema.parse({
      revision: Number(
        db.prepare("SELECT revision FROM workspace WHERE id=1").get()
          ?.revision ?? 0,
      ),
      projects: db
        .prepare("SELECT data FROM projects ORDER BY rowid")
        .all()
        .map((row) => JSON.parse(String(row.data))),
      tasks: db
        .prepare("SELECT data FROM tasks ORDER BY rowid")
        .all()
        .map((row) => JSON.parse(String(row.data))),
    })
  const operation = (operationId: string) => {
    const row = db
      .prepare(
        "SELECT payload,committed_revision AS committedRevision FROM operations WHERE id=?",
      )
      .get(operationId)

    return row
      ? {
          operationId,
          command: operationSchema.parse(JSON.parse(String(row.payload)))
            .command,
          committedRevision: Number(row.committedRevision),
          workspace: workspace(),
        }
      : undefined
  }

  const execute = (input: Operation) => {
    const op = operationSchema.parse(input)
    const payload = JSON.stringify(op)

    db.exec("BEGIN IMMEDIATE")

    try {
      const prior = db
        .prepare(
          "SELECT payload,committed_revision AS committedRevision FROM operations WHERE id=?",
        )
        .get(op.operationId)

      if (prior) {
        if (prior.payload !== payload)
          throw new StoreError(
            409,
            "Idempotency key was already used for a different operation",
          )
        const receipt = {
          operationId: op.operationId,
          command: op.command,
          committedRevision: Number(prior.committedRevision),
          workspace: workspace(),
        }

        db.exec("COMMIT")

        return receipt
      }

      const current = workspace()
      const command = op.command
      let changed = false
      const getTask = (id: string): Task => {
        const task = current.tasks.find((candidate) => candidate.id === id)

        if (!task) throw new StoreError(404, "Task not found")

        return task
      }

      const getProject = (id: string): Project => {
        const project = current.projects.find(
          (candidate) => candidate.id === id,
        )

        if (!project) throw new StoreError(404, "Project not found")

        return project
      }

      const stamp = iso(now())

      if (command.type === "task.create") {
        if (current.tasks.some((task) => task.id === command.task.id))
          throw new StoreError(409, "Task ID already exists")
        getProject(command.task.projectId)
        const task: Task = {
          ...command.task,
          completedAt: null,
          createdAt: stamp,
          updatedAt: stamp,
          version: 1,
        }

        db.prepare("INSERT INTO tasks (id,project_id,data) VALUES (?,?,?)").run(
          task.id,
          task.projectId,
          JSON.stringify(task),
        )
        changed = true
      } else if (
        command.type === "task.update" ||
        command.type === "task.complete"
      ) {
        const task = getTask(command.taskId)

        if (task.version !== command.expectedVersion)
          throw new StoreError(409, "Task version conflict; refresh and retry")
        const updated: Task =
          command.type === "task.update"
            ? {
                ...task,
                ...command.changes,
                updatedAt: stamp,
                version: task.version + 1,
              }
            : {
                ...task,
                completedAt: command.completed
                  ? (task.completedAt ?? stamp)
                  : null,
                updatedAt: stamp,
                version: task.version + 1,
              }

        getProject(updated.projectId)
        db.prepare("UPDATE tasks SET project_id=?,data=? WHERE id=?").run(
          updated.projectId,
          JSON.stringify(updated),
          updated.id,
        )
        changed = true
      } else if (command.type === "task.delete") {
        const task = getTask(command.taskId)

        if (task.version !== command.expectedVersion)
          throw new StoreError(409, "Task version conflict; refresh and retry")
        db.prepare("DELETE FROM tasks WHERE id=?").run(task.id)
        changed = true
      } else if (command.type === "project.create") {
        if (
          current.projects.some((project) => project.id === command.project.id)
        )
          throw new StoreError(409, "Project ID already exists")
        db.prepare("INSERT INTO projects (id,data) VALUES (?,?)").run(
          command.project.id,
          JSON.stringify(command.project),
        )
        changed = true
      } else if (command.type === "project.update") {
        if (command.project.id === "inbox")
          throw new StoreError(409, "Inbox cannot be changed")
        getProject(command.project.id)
        db.prepare("UPDATE projects SET data=? WHERE id=?").run(
          JSON.stringify(command.project),
          command.project.id,
        )
        changed = true
      } else {
        if (command.projectId === "inbox")
          throw new StoreError(409, "Inbox cannot be deleted")
        getProject(command.projectId)
        const inbox = getProject("inbox")

        for (const task of current.tasks.filter(
          (candidate) => candidate.projectId === command.projectId,
        )) {
          const moved = {
            ...task,
            projectId: inbox.id,
            updatedAt: stamp,
            version: task.version + 1,
          }

          db.prepare("UPDATE tasks SET project_id=?,data=? WHERE id=?").run(
            inbox.id,
            JSON.stringify(moved),
            moved.id,
          )
        }

        db.prepare("DELETE FROM projects WHERE id=?").run(command.projectId)
        changed = true
      }

      const revision = current.revision + (changed ? 1 : 0)

      if (changed)
        db.prepare("UPDATE workspace SET revision=? WHERE id=1").run(revision)
      db.prepare(
        "INSERT INTO operations (id,payload,committed_revision) VALUES (?,?,?)",
      ).run(op.operationId, payload, revision)
      const receipt = {
        operationId: op.operationId,
        command: op.command,
        committedRevision: revision,
        workspace: workspace(),
      }

      db.exec("COMMIT")

      return receipt
    } catch (error) {
      db.exec("ROLLBACK")

      throw error
    }
  }

  return { workspace, operation, execute, close: () => db.close() }
}
