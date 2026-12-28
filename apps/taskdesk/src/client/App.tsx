import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type SubmitEvent,
  type ReactNode,
} from "react"
import type { ReadonlyContext } from "@relayweave/statecharts"
import { useTaskdesk } from "./use-taskdesk.js"
import { makeOperation } from "./api.js"
import {
  dayKey,
  taskFieldsSchema,
  type Filter,
  type Project as ProjectData,
  type Task as TaskData,
  type TaskFields,
  type View,
} from "../shared/contracts.js"
import { selectTasks, viewTitle, type AppEvent } from "../app.js"
import { Icon } from "./Icon.js"
// Snapshot context is deeply readonly, and this view never mutates it.
type Project = ReadonlyContext<ProjectData>
type Task = ReadonlyContext<TaskData>
type Color = Project["color"]
const colors = [
  "coral",
  "orange",
  "amber",
  "green",
  "teal",
  "blue",
  "violet",
  "pink",
  "slate",
] as const
const priorities = [4, 3, 2, 1] as const
const emptyFields = (projectId: string): TaskFields => ({
  title: "",
  description: "",
  projectId,
  dueDate: null,
  priority: 4,
  labels: [],
})
const today = () => dayKey(new Date())
const displayDate = (value: string) =>
  new Date(`${value}T12:00:00`).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  })

function submit(
  actor: { send: (event: AppEvent) => void },
  command: Parameters<typeof makeOperation>[0],
) {
  actor.send({ type: "COMMIT", operation: makeOperation(command) })
}

export function App() {
  const { actor, snapshot, warning, clearWarning } = useTaskdesk()
  const { workspace, view, search, filter } = snapshot.context
  const labels = [...new Set(workspace.tasks.flatMap((task) => task.labels))]

  labels.sort()
  const [dialog, setDialog] = useState<"task" | "project" | null>(null)
  const [editing, setEditing] = useState<Task | null>(null)
  const [projectEditing, setProjectEditing] = useState<Project | null>(null)
  const [drawer, setDrawer] = useState(false)
  const [askDelete, setAskDelete] = useState<Task | Project | null>(null)
  const [taskProject, setTaskProject] = useState("inbox")
  const searchRef = useRef<HTMLInputElement>(null)
  const ready = snapshot.status === "active" && snapshot.value === "ready"
  const tasks = useMemo(
    () => selectTasks(snapshot.context, today()),
    [snapshot.context],
  )
  const activeTasks = workspace.tasks.filter((task) => !task.completedAt)
  const counts = (projectId?: string) =>
    activeTasks.filter((task) =>
      !projectId ? task.projectId === "inbox" : task.projectId === projectId,
    ).length
  const navigate = (next: View) => {
    actor.send({ type: "NAVIGATE", view: next })
    setDrawer(false)
  }

  const newTask = (
    projectId = view.startsWith("project:") ? view.slice(8) : "inbox",
  ) => {
    setEditing(null)
    setProjectEditing(null)
    setTaskProject(projectId)
    setDialog("task")
    setDrawer(false)
    setTimeout(
      () => document.querySelector<HTMLInputElement>("#task-title")?.focus(),
      0,
    )
  }

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDialog(null)
        setAskDelete(null)
        setDrawer(false)

        return
      }

      const target = event.target
      const editable =
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))

      if (editable || event.metaKey || event.ctrlKey || event.altKey) return

      if (event.key.toLowerCase() === "q") {
        event.preventDefault()
        newTask()
      }

      if (event.key === "/") {
        event.preventDefault()
        searchRef.current?.focus()
      }
    }

    window.addEventListener("keydown", keydown)

    return () => window.removeEventListener("keydown", keydown)
  })

  const changeFilter = (changes: Partial<Filter>) =>
    actor.send({ type: "FILTER", filter: { ...filter, ...changes } })
  const startEdit = (task: Task) => {
    setEditing(task)
    setDialog("task")
  }

  const openProject = (project?: Project) => {
    setProjectEditing(project ?? null)
    setDialog("project")
    setDrawer(false)
  }

  const selectedProject = view.startsWith("project:")
    ? workspace.projects.find((project) => project.id === view.slice(8))
    : undefined
  const isLoading = snapshot.value === "loading"

  return (
    <div className="taskdesk">
      {drawer && (
        <button
          aria-label="Close navigation"
          className="drawer-scrim"
          onClick={() => setDrawer(false)}
        />
      )}
      <aside
        className={`sidebar ${drawer ? "sidebar-open" : ""}`}
        aria-label="Main navigation"
      >
        <a
          className="brand"
          href="#"
          onClick={(event) => {
            event.preventDefault()
            navigate("inbox")
          }}
        >
          <span className="brand-mark">
            <Icon name="check" />
          </span>
          <span>taskdesk</span>
        </a>
        <div className="identity">
          <div className="avatar">Y</div>
          <div>
            <strong>Your workspace</strong>
            <small>Personal</small>
          </div>
          <Icon name="chevron" />
        </div>
        <div className="nav-section">
          <NavItem
            icon="inbox"
            label="Inbox"
            count={counts()}
            active={view === "inbox"}
            onClick={() => navigate("inbox")}
          />
          <NavItem
            icon="sun"
            label="Today"
            count={
              activeTasks.filter((task) => task.dueDate === today()).length
            }
            active={view === "today"}
            onClick={() => navigate("today")}
          />
          <NavItem
            icon="calendar"
            label="Upcoming"
            active={view === "upcoming"}
            onClick={() => navigate("upcoming")}
          />
          <NavItem
            icon="layers"
            label="All tasks"
            active={view === "all"}
            onClick={() => navigate("all")}
          />
          <NavItem
            icon="check"
            label="Completed"
            count={workspace.tasks.filter((task) => task.completedAt).length}
            active={view === "completed"}
            onClick={() => navigate("completed")}
          />
        </div>
        <div className="side-heading">
          <span>MY PROJECTS</span>
          <button
            className="icon-button"
            aria-label="Add project"
            onClick={() => openProject()}
            disabled={!ready}
          >
            <Icon name="plus" />
          </button>
        </div>
        <nav className="project-list" aria-label="Projects">
          {workspace.projects
            .filter((project) => project.id !== "inbox")
            .map((project) => (
              <div
                className={`project-nav ${view === `project:${project.id}` ? "selected" : ""}`}
                key={project.id}
              >
                <button
                  className="project-link"
                  onClick={() => navigate(`project:${project.id}`)}
                >
                  <span className={`project-dot color-${project.color}`} />
                  <span>{project.name}</span>
                  <small>{counts(project.id)}</small>
                </button>
                <button
                  className="project-more icon-button"
                  aria-label={`Edit ${project.name}`}
                  onClick={() => openProject(project)}
                >
                  <Icon name="more" />
                </button>
              </div>
            ))}
        </nav>
        <button
          className="add-project"
          onClick={() => openProject()}
          disabled={!ready}
        >
          <Icon name="plus" /> Add project
        </button>
        <div className="sidebar-bottom">
          <span className="local-mark">
            <Icon name="sparkle" />
          </span>
          <span>
            Private by design
            <br />
            <small>Saved on this device</small>
          </span>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <button
            className="mobile-menu icon-button"
            aria-label="Open navigation"
            onClick={() => setDrawer(true)}
          >
            <Icon name="menu" />
          </button>
          <label className="searchbox">
            <Icon name="search" />
            <input
              ref={searchRef}
              aria-label="Search tasks"
              placeholder="Search tasks"
              value={search}
              onChange={(event) =>
                actor.send({ type: "SEARCH", query: event.target.value })
              }
            />
            <kbd>/</kbd>
          </label>
          <div className="top-status">
            <span
              className={`status-dot ${snapshot.value === "saving" ? "is-saving" : ""}`}
            />
            {snapshot.value === "saving"
              ? "Saving…"
              : ready
                ? "All changes saved"
                : snapshot.value === "loadError" ||
                    snapshot.value === "saveError"
                  ? "Needs attention"
                  : "Connecting…"}
          </div>
        </header>
        {(snapshot.context.error || warning) && (
          <div className="notice" role="alert">
            <Icon name="alert" />
            <span>{snapshot.context.error ?? warning}</span>
            {warning && <button onClick={clearWarning}>Dismiss</button>}
            <button
              onClick={() =>
                actor.send({
                  type: snapshot.value === "saveError" ? "RETRY" : "REFRESH",
                })
              }
            >
              {snapshot.value === "saveError" ? "Retry save" : "Refresh"}
            </button>
            {snapshot.value === "saveError" && (
              <button onClick={() => actor.send({ type: "REFRESH" })}>
                Refresh latest
              </button>
            )}
          </div>
        )}
        <div className="content">
          <div className="page-heading">
            <div>
              <div className="eyebrow">
                {search.trim()
                  ? "SEARCH"
                  : selectedProject
                    ? "PROJECT"
                    : view === "today"
                      ? "YOUR DAY"
                      : "TASKS"}
              </div>
              <h1>
                {search.trim() ? "Search results" : viewTitle(view, workspace)}
              </h1>
              <p>
                {view === "today" && !search.trim()
                  ? new Date().toLocaleDateString(undefined, {
                      weekday: "long",
                      month: "long",
                      day: "numeric",
                    })
                  : selectedProject
                    ? "A little progress adds up."
                    : "Make space for what matters."}
              </p>
            </div>
            <button
              className="primary-button"
              onClick={() => newTask()}
              disabled={!ready}
            >
              <Icon name="plus" /> Add task <kbd>Q</kbd>
            </button>
          </div>
          <div className="toolbar">
            <div className="result-count">
              {tasks.length} {tasks.length === 1 ? "task" : "tasks"}
            </div>
            <div className="filters">
              <label>
                Priority
                <select
                  aria-label="Filter by priority"
                  value={filter.priority}
                  onChange={(event) =>
                    changeFilter({
                      priority: Number(
                        event.target.value,
                      ) as Filter["priority"],
                    })
                  }
                >
                  <option value={0}>Any priority</option>
                  {[1, 2, 3, 4].map((value) => (
                    <option key={value} value={value}>
                      Priority {value === 4 ? "none" : value}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Label
                <select
                  aria-label="Filter by label"
                  value={filter.label ?? ""}
                  onChange={(event) =>
                    changeFilter({ label: event.target.value || null })
                  }
                >
                  <option value="">All labels</option>
                  {labels.map((label) => (
                    <option key={label}>{label}</option>
                  ))}
                </select>
              </label>
              <label>
                Sort
                <select
                  aria-label="Sort tasks"
                  value={filter.sort}
                  onChange={(event) =>
                    changeFilter({ sort: event.target.value as Filter["sort"] })
                  }
                >
                  <option value="default">Default</option>
                  <option value="date">Due date</option>
                  <option value="priority">Priority</option>
                  <option value="title">Title</option>
                </select>
              </label>
            </div>
          </div>
          {isLoading ? (
            <div className="empty-state">
              <div className="empty-illustration loading-ring" />
              <h2>Getting things ready</h2>
              <p>Your tasks will be here in a moment.</p>
            </div>
          ) : (
            <TaskList
              tasks={tasks}
              view={search.trim() ? "all" : view}
              today={today()}
              projects={workspace.projects}
              ready={ready}
              onComplete={(task) =>
                submit(actor, {
                  type: "task.complete",
                  taskId: task.id,
                  expectedVersion: task.version,
                  completed: !task.completedAt,
                })
              }
              onEdit={startEdit}
              onDelete={setAskDelete}
              onAdd={() => newTask()}
            />
          )}
        </div>
        <footer className="footer">
          <span>
            {workspace.tasks.length} tasks · {workspace.projects.length - 1}{" "}
            projects
          </span>
          <span>
            q add task <i>·</i> / search
          </span>
        </footer>
      </main>
      {dialog === "task" && (
        <TaskDialog
          task={editing}
          workspaceProjects={workspace.projects}
          defaultProject={taskProject}
          defaultDueDate={view === "today" ? today() : null}
          ready={ready}
          onClose={() => setDialog(null)}
          onSave={(fields) => {
            submit(
              actor,
              editing
                ? {
                    type: "task.update",
                    taskId: editing.id,
                    expectedVersion: editing.version,
                    changes: fields,
                  }
                : {
                    type: "task.create",
                    task: { ...fields, id: crypto.randomUUID() },
                  },
            )
            setDialog(null)
          }}
        />
      )}
      {dialog === "project" && (
        <ProjectDialog
          project={projectEditing}
          ready={ready}
          onClose={() => setDialog(null)}
          onSave={(project) => {
            submit(
              actor,
              projectEditing
                ? {
                    type: "project.update",
                    project: { ...project, id: projectEditing.id },
                  }
                : {
                    type: "project.create",
                    project: { ...project, id: crypto.randomUUID() },
                  },
            )
            setDialog(null)
          }}
          onDelete={() => {
            if (projectEditing) {
              setAskDelete(projectEditing)
              setDialog(null)
            }
          }}
        />
      )}
      {askDelete && (
        <ConfirmDialog
          item={askDelete}
          ready={ready}
          onCancel={() => setAskDelete(null)}
          onConfirm={() => {
            if ("version" in askDelete)
              submit(actor, {
                type: "task.delete",
                taskId: askDelete.id,
                expectedVersion: askDelete.version,
              })
            else
              submit(actor, { type: "project.delete", projectId: askDelete.id })
            setAskDelete(null)
          }}
        />
      )}
    </div>
  )
}

function NavItem({
  icon,
  label,
  count,
  active,
  onClick,
}: {
  icon: string
  label: string
  count?: number
  active: boolean
  onClick: () => void
}) {
  return (
    <button className={`nav-item ${active ? "active" : ""}`} onClick={onClick}>
      <Icon name={icon} />
      <span>{label}</span>
      {count !== undefined && count > 0 && <small>{count}</small>}
    </button>
  )
}

function TaskList({
  tasks,
  view,
  today: currentDay,
  projects,
  ready,
  onComplete,
  onEdit,
  onDelete,
  onAdd,
}: {
  tasks: Task[]
  view: View
  today: string
  projects: readonly Project[]
  ready: boolean
  onComplete: (task: Task) => void
  onEdit: (task: Task) => void
  onDelete: (task: Task) => void
  onAdd: () => void
}) {
  if (!tasks.length)
    return (
      <div className="empty-state">
        <div className="empty-illustration">
          <Icon name={view === "completed" ? "check" : "sparkle"} />
        </div>
        <h2>
          {view === "completed" ? "Nothing completed yet" : "A clear slate"}
        </h2>
        <p>
          {view === "completed"
            ? "Finished tasks will find a home here."
            : "Enjoy the breathing room, or add a task to get started."}
        </p>
        {view !== "completed" && (
          <button className="text-button" onClick={onAdd} disabled={!ready}>
            <Icon name="plus" /> Create a task
          </button>
        )}
      </div>
    )
  const overdue = tasks.filter(
    (task) => !task.completedAt && task.dueDate && task.dueDate < currentDay,
  )
  const dueToday = tasks.filter(
    (task) => !task.completedAt && task.dueDate === currentDay,
  )
  const grouped =
    view === "today"
      ? [
          { title: "Overdue", values: overdue },
          { title: "Today", values: dueToday },
        ]
      : [{ title: "", values: tasks }]

  return (
    <div className="task-groups">
      {grouped.map(
        ({ title, values }) =>
          values.length > 0 && (
            <section className="task-section" key={title || "tasks"}>
              {title && (
                <h2 className="group-title">
                  {title}
                  <span>{values.length}</span>
                </h2>
              )}
              {values.map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  project={projects.find((item) => item.id === task.projectId)}
                  ready={ready}
                  onComplete={onComplete}
                  onEdit={onEdit}
                  onDelete={onDelete}
                />
              ))}
            </section>
          ),
      )}
    </div>
  )
}

function TaskRow({
  task,
  project,
  ready,
  onComplete,
  onEdit,
  onDelete,
}: {
  task: Task
  project?: Project
  ready: boolean
  onComplete: (task: Task) => void
  onEdit: (task: Task) => void
  onDelete: (task: Task) => void
}) {
  return (
    <article className={`task-row ${task.completedAt ? "task-done" : ""}`}>
      <button
        className={`complete-button priority-${task.priority}`}
        aria-label={
          task.completedAt ? `Reopen ${task.title}` : `Complete ${task.title}`
        }
        disabled={!ready}
        onClick={() => onComplete(task)}
      >
        {task.completedAt && <Icon name="check" />}
      </button>
      <button className="task-copy" onClick={() => onEdit(task)}>
        <span className="task-title">{task.title}</span>
        {task.description && (
          <span className="task-description">{task.description}</span>
        )}
        <span className="task-meta">
          {project && project.id !== "inbox" && (
            <span className="project-meta">
              <i className={`project-dot color-${project.color}`} />
              {project.name}
            </span>
          )}
          {task.dueDate && (
            <span
              className={`due-meta ${task.dueDate < dayKey(new Date()) && !task.completedAt ? "overdue-meta" : ""}`}
            >
              <Icon name="calendar" />
              {displayDate(task.dueDate)}
            </span>
          )}
          {task.labels.map((label) => (
            <span className="label-chip" key={label}>
              {label}
            </span>
          ))}
        </span>
      </button>
      <span
        className={`priority-mark priority-text-${task.priority}`}
        aria-label={`Priority ${task.priority === 4 ? "none" : task.priority}`}
        title={`Priority ${task.priority === 4 ? "none" : task.priority}`}
      >
        {task.priority < 4 && <Icon name="flag" />}
      </span>
      <div className="task-actions">
        <button
          className="icon-button"
          aria-label={`Edit ${task.title}`}
          onClick={() => onEdit(task)}
        >
          <Icon name="edit" />
        </button>
        <button
          className="icon-button"
          aria-label={`Delete ${task.title}`}
          disabled={!ready}
          onClick={() => onDelete(task)}
        >
          <Icon name="trash" />
        </button>
      </div>
    </article>
  )
}

function DialogFrame({
  title,
  onClose,
  children,
  className = "",
}: {
  title: string
  onClose: () => void
  children: ReactNode
  className?: string
}) {
  const dialogRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    const dialog = dialogRef.current

    if (!dialog) return
    const focusable = () => [
      ...dialog.querySelectorAll<HTMLElement>(
        'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])',
      ),
    ]

    if (!dialog.contains(document.activeElement)) focusable()[0]?.focus()
    const trapFocus = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return
      const elements = focusable()
      const first = elements[0]
      const last = elements.at(-1)

      if (!first || !last) {
        event.preventDefault()
        dialog.focus()

        return
      }

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener("keydown", trapFocus)

    return () => {
      document.removeEventListener("keydown", trapFocus)
      previousFocus?.focus()
    }
  }, [])

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`dialog ${className}`}
      >
        <header className="dialog-header">
          <h2>{title}</h2>
          <button
            className="icon-button"
            aria-label="Close dialog"
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </header>
        {children}
      </section>
    </div>
  )
}

function TaskDialog({
  task,
  workspaceProjects,
  defaultProject,
  defaultDueDate,
  ready,
  onClose,
  onSave,
}: {
  task: Task | null
  workspaceProjects: readonly Project[]
  defaultProject: string
  defaultDueDate: string | null
  ready: boolean
  onClose: () => void
  onSave: (fields: TaskFields) => void
}) {
  const [fields, setFields] = useState<TaskFields>(
    task
      ? {
          title: task.title,
          description: task.description,
          projectId: task.projectId,
          dueDate: task.dueDate,
          priority: task.priority,
          labels: [...task.labels],
        }
      : { ...emptyFields(defaultProject), dueDate: defaultDueDate },
  )
  const [labelsText, setLabelsText] = useState(task?.labels.join(", ") ?? "")
  const [formError, setFormError] = useState<string | null>(null)
  const save = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    const parsed = taskFieldsSchema.safeParse({
      ...fields,
      labels: labelsText
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    })

    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? "Check the task details.")

      return
    }

    onSave(parsed.data)
  }

  return (
    <DialogFrame title={task ? "Edit task" : "Add a task"} onClose={onClose}>
      <form className="dialog-form" onSubmit={save}>
        {formError && <p role="alert">{formError}</p>}
        <label className="field-title">
          Task name
          <input
            id="task-title"
            autoFocus
            required
            maxLength={300}
            placeholder="e.g. Plan the week"
            value={fields.title}
            onChange={(event) =>
              setFields({ ...fields, title: event.target.value })
            }
          />
        </label>
        <label>
          Description
          <textarea
            rows={3}
            maxLength={5000}
            placeholder="Add a little more detail…"
            value={fields.description}
            onChange={(event) =>
              setFields({ ...fields, description: event.target.value })
            }
          />
        </label>
        <div className="form-grid">
          <label>
            Due date
            <input
              type="date"
              value={fields.dueDate ?? ""}
              onChange={(event) =>
                setFields({ ...fields, dueDate: event.target.value || null })
              }
            />
          </label>
          <label>
            Priority
            <select
              value={fields.priority}
              onChange={(event) =>
                setFields({
                  ...fields,
                  priority: Number(
                    event.target.value,
                  ) as TaskFields["priority"],
                })
              }
            >
              {priorities.map((priority) => (
                <option key={priority} value={priority}>
                  {priority === 4 ? "No priority" : `Priority ${priority}`}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Project
          <select
            value={fields.projectId}
            onChange={(event) =>
              setFields({ ...fields, projectId: event.target.value })
            }
          >
            {workspaceProjects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Labels <small>(comma separated, up to 8)</small>
          <input
            value={labelsText}
            placeholder="work, personal"
            onChange={(event) => setLabelsText(event.target.value)}
          />
        </label>
        <footer className="dialog-actions">
          <button type="button" className="secondary-button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-button" disabled={!ready}>
            {task ? "Save changes" : "Add task"}
          </button>
        </footer>
      </form>
    </DialogFrame>
  )
}

function ProjectDialog({
  project,
  ready,
  onClose,
  onSave,
  onDelete,
}: {
  project: Project | null
  ready: boolean
  onClose: () => void
  onSave: (project: Omit<Project, "id">) => void
  onDelete: () => void
}) {
  const [name, setName] = useState(project?.name ?? "")
  const [color, setColor] = useState<Color>(project?.color ?? "coral")
  const [formError, setFormError] = useState<string | null>(null)
  const save = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()

    if (!name.trim()) {
      setFormError("Enter a project name.")

      return
    }

    onSave({ name: name.trim(), color })
  }

  return (
    <DialogFrame
      title={project ? "Project settings" : "Create a project"}
      onClose={onClose}
    >
      <form className="dialog-form" onSubmit={save}>
        {formError && <p role="alert">{formError}</p>}
        <label>
          Project name
          <input
            autoFocus
            required
            maxLength={80}
            value={name}
            placeholder="e.g. Home refresh"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <fieldset className="color-field">
          <legend>Project color</legend>
          <div className="color-options">
            {colors.map((value) => (
              <button
                key={value}
                type="button"
                className={`color-choice color-${value} ${color === value ? "color-chosen" : ""}`}
                aria-label={`${value} color`}
                aria-pressed={color === value}
                onClick={() => setColor(value)}
              />
            ))}
          </div>
        </fieldset>
        <footer className="dialog-actions">
          {project && (
            <button
              type="button"
              className="danger-text"
              disabled={!ready}
              onClick={onDelete}
            >
              Delete project
            </button>
          )}
          <span />
          <button type="button" className="secondary-button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary-button" disabled={!ready}>
            {project ? "Save project" : "Create project"}
          </button>
        </footer>
      </form>
    </DialogFrame>
  )
}

function ConfirmDialog({
  item,
  ready,
  onCancel,
  onConfirm,
}: {
  item: Task | Project
  ready: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const project = !("version" in item)

  return (
    <DialogFrame
      title={project ? "Delete project?" : "Delete task?"}
      onClose={onCancel}
    >
      <div className="confirm-content">
        <p>
          {project ? (
            <>
              <strong>{item.name}</strong> and its project will be removed. Its
              tasks will be moved to Inbox.
            </>
          ) : (
            <>
              “<strong>{item.title}</strong>” will be permanently deleted.
            </>
          )}
        </p>
        <footer className="dialog-actions">
          <button className="secondary-button" onClick={onCancel}>
            Keep it
          </button>
          <button
            className="delete-button"
            disabled={!ready}
            onClick={onConfirm}
          >
            Delete {project ? "project" : "task"}
          </button>
        </footer>
      </div>
    </DialogFrame>
  )
}
