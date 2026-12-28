# @relayweave/workbench

Local React/Vite statechart workbench backed by the
`@relayweave/statecharts` planner and actor runtime. It opens the read-only
[explorer](../../packages/statecharts-explorer) over the example machines;
**Live session** (`#/live`) keeps the interactive tooling.

## Run locally

From the repository root:

```bash
pnpm install
pnpm run build
pnpm --filter @relayweave/workbench dev
```

Open the loopback URL printed by Vite (normally `http://127.0.0.1:5173`).
The app has no account, provider, or external service requirement. Example save
effects in the live session persist browser-local data; sandbox uses
deterministic replacements.

```bash
pnpm --filter @relayweave/workbench build
pnpm --filter @relayweave/workbench test
```

Production assets separate React rendering, XYFlow graph dependencies and Query
into stable vendor chunks; the live session and its dark stylesheet load lazily.
This is a caching boundary, not a claim to reduce total initial JavaScript.
Preview the actual production assets:

```bash
pnpm --filter @relayweave/workbench exec vite preview --host 127.0.0.1
```

## Explorer

Machines live in [`src/machines`](src/machines) as `*.machine.ts` exports with
code-owned `*.scenarios.ts` recordings, configured by
[`statecharts.config.json`](statecharts.config.json) (`RESET` is a configured
disruption). The workbench loads them through Vite with the same discovery and
analysis as the CLI; run the CLI against the same files from this directory:

```bash
pnpm exec statecharts visualize
```

Scenarios are recorded in the browser on the real engine with controlled
services, so recording and playback never call the browser-local save. **Open
file** uses Vite's development `/__open-in-editor` endpoint and is absent from
static builds.

## Live session

- The graph is generated from each example machine's compiled graph model
  (protocol version 2), including ordered alternatives, eventless/delayed
  transitions, completion/error paths, forbidden handlers, history defaults,
  targetless updates, and self/reentry metadata.
- The form walkthrough uses real actors and includes ordered validation/fallback
  alternatives, nested review notes that explicitly forbid submission until
  returning to summary, shallow-history return, a targetless 15-second review
  timer, wildcard handling, and real save completion/error paths.
- Guard outcomes and transition/conflict decisions come from actual runtime
  inspection; the workbench never invokes guards a second time.
  Condition rows show the latest live evidence, not decisions replayed for a
  historical snapshot. Graph labels remain compact; select a handler for detail.
- Sandbox injects deterministic simulation services that never perform writes.
  The same form machine can use the provider-free service or an explicitly
  composed TanStack Query mutation client.
- Event payloads are parsed as JSON and checked against the selected event
  shape before sending. History selection is read-only and stays visibly
  separate from live execution; return to latest explicitly to resume injection.
- Graph export/import covers versioned structural metadata only. Named actions,
  guards, and services are not serialized as executable closures or evaluated
  from pasted data. Imported graphs are read-only.
  Export opens selectable JSON without requiring clipboard permissions.
- Execution checkpoints are a separate, versioned export/restore flow, limited
  to the current LIVE actor (never sandbox or historical navigation). Restore
  validates root context; pending work requires explicit approval and a
  side-effect restart warning. Checkpoints are not timeline entries.
- Inspection evidence is owned by the selected actor session tree. Replaced
  sessions (including pending service cleanup) cannot append to the new
  timeline; invoked-child events from the current session remain visible.
- Live snapshots subscribe to the selected actor through React's external-store
  contract; changing models never renders a prior actor's context into new form
  fields, even in an intermediate commit.
- Everything runs in the browser; live event injection is not exposed over a
  network port.
- The workbench uses UI-only ELK layered layout for compound/parallel containment,
  distinct ports, orthogonal routes and reserved transition-label geometry.
  Layout is separate from actor execution and never evaluates a guard.
- Targetless/forbidden handlers and transitions into their own descendant scope
  are shown once in the owning state. They are selectable rules, not misleading
  reentry loops or long global reset wires. Self/reentry and cross-scope paths
  remain routed transitions; imported opaque IDs retain exact selection identity.
- Main and verification canvases own separate XYFlow viewports. Fit, 100% scale,
  Focus state and expanded reading mode keep large graphs inspectable; Escape
  exits expanded mode and restores focus. Selected states expose every scoped
  transition, including overflow rules, without executing them.
- Actor/highlight changes reuse definition layout. History/imported mode does not
  borrow live transition highlights, and verification highlights only transitions
  actually executed in the selected trace frame.

## Bounded verification reports

Choose **Verification** to run the isolated review/save demo or inspect a report
produced by `statecharts check --json`. Paste a single `VerificationReport` or
the CLI `{ "version": 1, "reports": [...] }` envelope, or upload JSON. Report
navigation displays inert trace data and the report's own compiled graph; it
never replays imported events or attaches operations to the live actor. Closing
the view returns to the same live session.

The broken-rule and fixed-rule demos use `checkMachine` with an isolated
review/save chart and controlled save outcomes; they never call the workbench's
local-save service or write browser storage. A `bounded` result means only that
the explicitly supplied paths were explored within their declared limits.
`incomplete` reports scope/execution limitations, and a counterexample shows
the shortest failing trace available to the verifier. Bounded verification is
not a formal proof, unbounded verification, or liveness check.

## Local data and safety

Successful saves atomically persist a versioned record and commit count under
`relayweave.workbench.save.v1` in browser localStorage. Names/addresses never leave
this origin. An email containing `fail` exercises the error/retry path. Sandbox
services do not write; history navigation only reads recorded snapshots.

Reset starts a new actor; it does not roll back committed records. Query-backed
mutations may complete after their waiting actor exits. Clear the named
localStorage key in browser developer tools to remove the demo's saved data.

## Dependencies

Runtime: React, React DOM, `@xyflow/react`, `elkjs`, `@relayweave/statecharts`,
`@relayweave/statecharts-query`, and `@tanstack/query-core`. ELK is a workbench
dependency only; the production statechart core remains dependency-free.
Development: Vite, its React plugin, Vitest, and the shared Relayweave
TypeScript/Vitest configuration.
