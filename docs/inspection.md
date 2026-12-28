# Graph and inspection protocol

Core public exports: `GraphModel`, `GraphNode`, `GraphEdge`, `InspectionEvent`, `parseGraph`; `machine.getGraph()` returns the compiled definition. Version **2** is a structural protocol, not a persisted actor or executable machine format. The parser rejects version 1; consumers should export fresh graphs rather than treating older graphs as compatible.

## Graph

```ts
interface GraphModel {
  version: 2
  id: string
  nodes: readonly GraphNode[]
  edges: readonly GraphEdge[]
}
```

Nodes have stable `id`, `key`, optional `parent`, `type`, optional `initial`,
`history`, and `historyTarget`, `tags`, optional `meta`, named `entry`/`exit`
actions and `{id,src}` invocation descriptions. Root is included. Edges have
stable `id`, `source`, resolved `targets`, event descriptor, optional guard
name, named actions, and `reenter`, plus required `kind`, alternative `order`,
and `forbidden`. `kind` distinguishes event, eventless (`always`), delayed
(`after`), completion (`done`), and error (`error`) transitions. Delayed edges
include `delay`; invocation completion/error edges include `invocationId`.

Edge alternatives retain source ordering. An unguarded edge is the explicit
fallback when present; `forbidden: true` means an explicitly undefined handler
consumes an event, unlike a targetless handler (`targets: []`, `forbidden:
false`) which may still run actions without changing configuration. Self-target
and `reenter` are distinct metadata; root and wildcard event descriptors are
not rewritten as ordinary child-state events. History nodes mark shallow/deep
history and `historyTarget` identifies an explicit default target where set.

History defaults are resolved structurally through explicit history targets
and, when absent, the containing parent's initial child. Imports reject cycles
in either form with a path-bearing diagnostic; chains ending in a concrete
descendant remain valid. Timer and transition identifiers are opaque labels, not
delimiter-parsed protocol fields. The `relayweave.after.` event prefix marks
delayed transitions.

Runtime events and action descriptors use the reserved `relayweave.*` namespace,
including initialization, completion, errors and timers. Regenerate graph
exports and checkpoints produced by builds using an older namespace.

`parseGraph(unknown)` validates untrusted input and throws useful path-bearing
errors. Consumers must not evaluate imported names or strings. Exporting a
function name cannot export its closure, input validator, credentials or
service implementation. Workbench imports are structural viewing only;
selected built-in examples own executable behavior.

## Live inspection

Pass `inspect(event)` when creating an actor. Every record carries `version`,
monotonic `sequence`, `actorId` and `type`; optional fields include the causal
object `event`, `nodeId`, `transitionId`, `invocationId`, guard `result`,
structural `snapshot` and event-specific `detail`.

Guard results are captured during actual selection, not by evaluating guards
again for the inspector. A passed guard is not evidence of a selected
transition. Workbench labels selected transitions, guard rejections,
conflicted transitions, and unobserved decisions separately using actual
inspection records. A conflict record identifies the rejected transition and
the selected winner; it does not require reevaluating guards.

Inspection is opt-in and does not serialize when disabled. A sink should redact
sensitive event/context fields before storage, bound retained records, and keep
clock/timestamp policy explicit. Do not mutate event objects, context or
snapshots retained in traces. The workbench bounds its local timeline and
distinguishes LIVE, HISTORY, SANDBOX, and execution checkpoint restore.

Each workbench recorder is bound to one complete actor session tree, including
legitimately invoked children. Replacing the model, provider, execution mode,
checkpoint, or unmount makes prior callbacks ineligible before deferred cleanup
runs, so old cleanup and queued emissions cannot change new-session evidence
or its causal timeline label.

## Safety

No transport or network injection endpoint exists in core. Live injection is an
explicit in-process actor reference. History reads saved snapshots; it must
never call send, invoke or replay action effects. Sandbox uses deterministic,
isolated services; it cannot export executable checkpoints. Assignments/guards
are user functions and must be pure; this is not a security sandbox for
arbitrary source code.

Execution checkpoints are distinct from graph JSON and historical timeline
snapshots. A machine must declare a nonempty version; applications must bump it
when function behavior changes. The workbench exports/restores checkpoints only
for the current LIVE built-in actor, validates its root context, and presents
pending promise/callback restarts with explicit approval and a side-effect
warning. Restore skips entry/action replay. Timers resume as paused remaining
durations; offline time is not charged. This is not exactly-once execution or
backend rollback.

Timer and transition identifiers are opaque canonical identities. Since their
compiled edge IDs participate in structural checkpoint compatibility, affected
checkpoints created before an identity change may be rejected on restore; the
graph protocol version remains 2.

Executable JSON import, distributed trace transport, and graphical source
editing are intentionally unsupported.
