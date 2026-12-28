# Taskdesk

A single-user task workspace powered by Relayweave Statecharts.
React/Vite frontend, Hono/Zod API and durable native SQLite.

## Run

Node **24+**, pnpm **11.9.0**. From the repository root:

```sh
pnpm install
pnpm exec turbo run build --filter=@relayweave/taskdesk...
pnpm --filter @relayweave/taskdesk start
```

Open **http://127.0.0.1:5360**. No accounts, keys or external services.
The database seeds a small editable workspace only when first created.

Development with frontend HMR and an API watcher:

```sh
pnpm --filter @relayweave/taskdesk dev
# Frontend: http://127.0.0.1:5361; API: http://127.0.0.1:5360
```

## Features

- Inbox, Today including overdue tasks, Upcoming, All tasks and Completed.
- Create/edit/delete/complete/reopen tasks; descriptions, calendar due dates,
  four priorities, project assignment and labels.
- Create/rename/recolor/delete projects. Deletion moves their tasks to Inbox.
- Global search including notes/projects/labels; priority/label filters and sorting.
- Responsive navigation, keyboard-accessible dialogs; `q` adds a task,
  `/` focuses search and Escape closes dialogs/navigation.
- Visible saving/error states; retry retains the original operation ID.
  Refresh latest resolves stale-version conflicts without silently overwriting edits.
- Validated execution checkpoints resume unfinished changes after reload.

## Ownership and recovery

`src/app.ts` owns the actual machine: loading, ready, saving, loadError and
saveError. Navigation/search/filter changes are targetless and do not restart
pending writes. A second submission while saving is explicitly forbidden.
React uses `useActorRef`/`useSelector` from the React binding, not a second interpreter.

The API commits data and operation receipts in one SQLite transaction. Reusing
an operation ID with another payload is rejected; task versions reject stale edits.
Reconciliation returns the current workspace, not a stale cached response.

Each tab stores its pending execution checkpoint in its own sessionStorage under
`taskdesk.execution.v1`; another tab cannot clear it. Context and captured commands are validated before
the application's explicit restart policy approves them. The client checks the
durable receipt before replay; retries use the same immutable command/key.
Unmount/stop cannot overwrite an active recovery checkpoint with a stopped actor.
Cancelling a request is not server rollback. SQLite is authoritative; browser
storage failures are reported rather than treated as lost server data.
Reloading the same tab retains recovery data. Closing a tab discards its
uncommitted intent; already committed task data remains in SQLite.

## Configuration and data

| Variable            | Default                                   | Purpose                                                |
| ------------------- | ----------------------------------------- | ------------------------------------------------------ |
| `TASKDESK_PORT`     | `5360`                                    | Loopback-only API/production web port                  |
| `TASKDESK_DATABASE` | repository `.tools/taskdesk/tasks.sqlite` | SQLite path; use an absolute path for custom locations |

Stop the app before copying/removing its database and WAL files. Data and durable
operation receipts survive server restarts. Never commit the database.

This is a local, unauthenticated, single-user application. Do not expose it
publicly. It has no accounts, collaboration, cloud sync, recurrence, reminders
or third-party integrations; do not add those interfaces as no-op controls.

## Checks

```sh
pnpm --filter @relayweave/taskdesk typecheck
pnpm --filter @relayweave/taskdesk test
pnpm --filter @relayweave/taskdesk build
```

Behavioral tests use real SQLite and Hono request handling, plus the actual statechart runtime
for pending-write navigation, duplicate submission, recovery and conflict handling.
