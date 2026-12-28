import {
  type RestoreActorOptions,
  type DoneActorEvent,
  type ReadonlyContext,
  assign,
  fromPromise,
  setup,
} from "@relayweave/statecharts"
import { z } from "zod"
import {
  filterSchema,
  operationSchema,
  viewSchema,
  workspaceSchema,
} from "./shared/contracts.js"
import type {
  Filter,
  Operation,
  Receipt,
  Task,
  View,
  Workspace,
} from "./shared/contracts.js"

export interface TaskApi {
  load(signal: AbortSignal): Promise<Workspace>
  commit(operation: Operation, signal: AbortSignal): Promise<Receipt>
}

export const contextSchema = z.strictObject({
  workspace: workspaceSchema,
  view: viewSchema,
  search: z.string().max(300),
  filter: filterSchema,
  pending: operationSchema.nullable(),
  error: z.string().nullable(),
})
export type AppContext = z.infer<typeof contextSchema>
export type AppEvent =
  | { type: "NAVIGATE"; view: View }
  | { type: "SEARCH"; query: string }
  | { type: "FILTER"; filter: Filter }
  | { type: "COMMIT"; operation: Operation }
  | { type: "RETRY" }
  | { type: "REFRESH" }

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "The operation could not be completed."
}

export function createTaskMachine(api: TaskApi) {
  return setup({
    types: {} as {
      context: AppContext
      events: AppEvent
      input: { view: View }
    },
    actors: {
      load: fromPromise<Workspace, void>(({ signal }) => api.load(signal)),
      commit: fromPromise<Receipt, Operation>(({ input, signal }) =>
        api.commit(input, signal),
      ),
    },
  }).createMachine({
    id: "taskdesk",
    version: "1.0.0",
    context: ({ input }) => ({
      workspace: { revision: 0, projects: [], tasks: [] },
      view: input.view,
      search: "",
      filter: { priority: 0, label: null, sort: "default" },
      pending: null,
      error: null,
    }),
    initial: "loading",
    on: {
      NAVIGATE: {
        actions: assign(({ event }) => ({
          view: event.view,
          search: "",
          filter: { priority: 0, label: null, sort: "default" },
        })),
      },
      SEARCH: { actions: assign(({ event }) => ({ search: event.query })) },
      FILTER: { actions: assign(({ event }) => ({ filter: event.filter })) },
    },
    states: {
      loading: {
        invoke: {
          id: "load-workspace",
          src: "load",
          onDone: {
            target: "ready",
            actions: assign<AppContext, DoneActorEvent<Workspace>>(
              ({ event }) => ({
                workspace: event.output,
                error: null,
              }),
            ),
          },
          onError: {
            target: "loadError",
            actions: assign(({ event }) => ({
              error: errorMessage(event.error),
            })),
          },
        },
      },
      ready: {
        on: {
          COMMIT: {
            target: "saving",
            actions: assign(({ event }) => ({
              pending: operationSchema.parse(event.operation),
              error: null,
            })),
          },
          REFRESH: "loading",
        },
      },
      saving: {
        on: { COMMIT: {} },
        invoke: {
          id: "commit-operation",
          src: "commit",
          input: ({ context }) => {
            if (context.pending === null)
              throw new Error("saving requires an operation")

            return context.pending
          },
          onDone: {
            target: "ready",
            actions: assign<AppContext, DoneActorEvent<Receipt>>(
              ({ context, event }) => ({
                workspace:
                  event.output.workspace.revision >= context.workspace.revision
                    ? event.output.workspace
                    : context.workspace,
                view:
                  context.pending?.command.type === "project.delete" &&
                  context.view ===
                    `project:${context.pending.command.projectId}`
                    ? "inbox"
                    : context.view,
                pending: null,
                error: null,
              }),
            ),
          },
          onError: {
            target: "saveError",
            actions: assign(({ event }) => ({
              error: errorMessage(event.error),
            })),
          },
        },
      },
      loadError: { on: { RETRY: "loading", REFRESH: "loading" } },
      saveError: {
        on: {
          RETRY: {
            target: "saving",
            actions: assign<AppContext, AppEvent>(() => ({ error: null })),
          },
          REFRESH: {
            target: "loading",
            actions: assign<AppContext, AppEvent>(() => ({
              pending: null,
              error: null,
            })),
          },
        },
      },
    },
  })
}

export function selectTasks(
  context: ReadonlyContext<AppContext>,
  today: string,
): ReadonlyContext<Task>[] {
  const query = context.search.trim().toLocaleLowerCase()
  const tasks = context.workspace.tasks.filter((task) => {
    if (query) {
      const project = context.workspace.projects.find(
        (item) => item.id === task.projectId,
      )

      if (
        !`${task.title} ${task.description} ${task.labels.join(" ")} ${project?.name ?? ""}`
          .toLocaleLowerCase()
          .includes(query)
      )
        return false
    } else {
      if (context.view === "completed") {
        if (task.completedAt === null) return false
      } else {
        if (task.completedAt !== null) return false

        if (context.view === "inbox" && task.projectId !== "inbox") return false

        if (
          context.view === "today" &&
          (task.dueDate === null || task.dueDate > today)
        )
          return false

        if (
          context.view === "upcoming" &&
          (task.dueDate === null || task.dueDate < today)
        )
          return false

        if (
          context.view.startsWith("project:") &&
          task.projectId !== context.view.slice(8)
        )
          return false
      }
    }

    return (
      (context.filter.priority === 0 ||
        task.priority === context.filter.priority) &&
      (context.filter.label === null ||
        task.labels.includes(context.filter.label))
    )
  })
  const sort = context.filter.sort

  tasks.sort((left, right) => {
    if (sort === "title") return left.title.localeCompare(right.title)

    if (sort === "priority")
      return (
        left.priority - right.priority || left.title.localeCompare(right.title)
      )

    return (
      (left.dueDate ?? "9999").localeCompare(right.dueDate ?? "9999") ||
      left.priority - right.priority ||
      left.createdAt.localeCompare(right.createdAt)
    )
  })

  return tasks
}

export function viewTitle(
  view: View,
  workspace: ReadonlyContext<Workspace>,
): string {
  if (view.startsWith("project:"))
    return (
      workspace.projects.find((project) => project.id === view.slice(8))
        ?.name ?? "Project"
    )

  switch (view) {
    case "today":
      return "Today"
    case "inbox":
      return "Inbox"
    case "upcoming":
      return "Upcoming"
    case "completed":
      return "Completed"
    case "all":
      return "All tasks"
    default:
      return "Project"
  }
}

export function taskRestoreOptions(
  snapshot: unknown,
): RestoreActorOptions<AppContext> {
  if (
    typeof snapshot !== "object" ||
    snapshot === null ||
    !("state" in snapshot) ||
    typeof snapshot.state !== "object" ||
    snapshot.state === null ||
    !("context" in snapshot.state)
  )
    throw new TypeError("Invalid execution checkpoint")
  const context = contextSchema.parse(snapshot.state.context)

  if (!context.pending)
    throw new TypeError("Checkpoint has no unfinished change")
  const expected = JSON.stringify(context.pending)

  return {
    snapshot,
    restore: {
      context: (value) => contextSchema.parse(value),
      restartInvocations(invocation) {
        const input = operationSchema.safeParse(invocation.input)

        return (
          invocation.id === "commit-operation" &&
          invocation.src === "commit" &&
          invocation.logicType === "promise" &&
          input.success &&
          JSON.stringify(input.data) === expected
        )
      },
    },
  }
}
