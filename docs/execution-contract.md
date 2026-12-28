# Execution contract

Relayweave separates compiled definitions, pure transition planning and the effectful actor interpreter.

## Ownership

Compilation validates a definition once and resolves stable node/transition IDs. Pure planning selects transitions over a real active configuration, computes exits and entries, evaluates pure guards/reducers, and returns ordered effects. The actor alone owns FIFO delivery, clock handles, service scopes and imperative action execution. React, Query and graph rendering cannot change transition semantics.

## Macrosteps

- Select deepest enabled handlers, then ancestor fallback. An explicit forbidden handler consumes an event; rejected guards do not.
- Select compatible orthogonal transitions; conflicting exits prefer descendants and deterministic definition order.
- Exit deepest-first, transition actions in definition order, enter ancestors-first. Retained parents do not restart. Targetless transitions retain configuration; self-target and `reenter` have separate lifecycle semantics.
- A macrostep has two phases. **Planning** is pure and finishes first: select transitions, then compute exits, entries, assignments in order (preserving the causal event object), raised internal events and eventless settling, producing the next state and an ordered effect list. **Effects** then run in that order: imperative actions, emitted events, service/timer starts and cancellations. Assignments and context factories therefore never observe the effects of the same macrostep, and a failing effect reports the previous committed state. Reentrant external sends wait in the mailbox until the macrostep is published.
- Publication follows observable change: a processed event that changes nothing observable keeps the current snapshot (`getSnapshot()` returns the same object and subscribers are not notified). Nothing observable means the same context object, active configuration, history, completed states and status/output/error, and a step that neither exited nor started a state that owns services or timers (a self-transition that restarts a service still publishes). Every other processed event publishes exactly one settled snapshot, after eventless transitions and raised events settle; intermediate configurations are never published. Snapshot identity therefore signals change. Unhandled events, rejected guards, forbidden handlers and targetless transitions without assignment publish nothing, but their imperative actions still run. Pure `transition()` returns the input snapshot object when nothing changed (effects are still listed), `inspect` records the event and its decisions but no `snapshot` record for an unchanged step, and `persistCheckpoints` writes only after publications. Snapshots in the same active configuration share `value` (deep-frozen), `active`, `tags` (a `ReadonlySet`), `matches`, `hasTag` and `getMeta`; `can` is per snapshot. Treat them as immutable.
- Initial planning, including context factories and entry assignments, runs when the actor is constructed and is pure. Constructing an actor must not start services, timers or imperative actions; `start()` commits the initial effects and publishes the initial snapshot. The snapshot of an unstarted actor already reports `status: "active"`.
- Events sent before `start()` are queued in order and delivered after the initial effects commit, so `snapshot.can(event)` before start is honest. Events sent to stopped, completed or failed actors are ignored; stopping or completing before start discards the queue.
- Context factories run per actor. Static JSON-like defaults are cloned per actor; `createMachine` rejects static values that cloning cannot reproduce (functions, symbols, class instances) and points to a context factory. Plain objects and arrays reachable from the context (initial, assigned, restored or derived from input) are deep-frozen in place at planning time, skipping subtrees already frozen, so mutation throws in strict mode and earlier snapshots cannot change. Class instances, `Map`, `Set`, `Date` and functions are not frozen or traversed and stay mutable; immutable updates of those, and impure reducers, remain application responsibility. Because freezing is in place, values you return from a factory or reducer become frozen, including objects shared with your own code.
- `createActor` resolves every guard, action, actor and delay referenced by name (including those of invoked child machines) before planning and throws one `TypeError` listing all missing names with their definition paths. Simulation actors (`effects: false`) skip actors and delays.
- If an imperative action fails, the error snapshot preserves the last committed macrostep's configuration/context/output; later planned assignments and entries are not reported as committed. Effects already performed are not rolled back. A failure that no subscriber handles with an `error` callback is reported to the host as an `UnhandledActorError` (machine id, definition path when known, original error as `cause`) through `ActorOptions.reportError`, defaulting to `globalThis.reportError`, else `console.error`; `snapshot.error` still holds the original thrown value. Mutating the frozen context in an action, guard or assignment fails with a `TypeError` naming the definition path, explaining that context is frozen and pointing to `assign`; the engine error is kept as `cause`.

## Lifecycle and effects

State exit, terminal completion, error and stop invalidate invocation generations and clean state-owned resources exactly once. Late promise results are ignored even if the producer ignores abort. Callback sources may emit synchronously before returning their disposer; registration and cancellation must still be race-safe. Repeated callback events are not finite completion.

Callback disposers must return synchronously; Promise-like cleanup is diagnosed. A first cleanup fault fails an active actor while remaining scopes still close. Secondary or post-terminal cleanup faults remain host-visible without replacing the first error or reviving a stopped actor. Remote shutdown acknowledgement belongs in an explicit state/invocation, not an async disposer.

Timers use an injected clock. Retained ancestors retain timers/services. Explicit reentry restarts only the exited scopes. Cancellation is cooperative, never transactional rollback.

The default clock splits oversized native delays into cancellable countdown chunks instead of letting the host clamp them to an immediate timeout. Injected clocks retain their own supported duration range.

Snapshot, emitted-event and terminal consumer exceptions are reported asynchronously to the host without interrupting execution or peer subscribers. Guard/action/service failures follow their runtime error routing. Runtime and compile errors name definition paths in one style (`machine.states.a.on.GO.target`, nested `machine.states.a.states.b.entry`). Inspection failures are isolated from transition selection.

Startup inspection and asynchronous timer/service outcome delivery are serialized before draining queued events. Inspection cannot checkpoint between removing a resource and applying its outcome. Settled snapshot subscribers retain quiescent checkpoint access when no mailbox event is pending; `persistCheckpoints` removes that ordering concern by writing only after the macrostep chain and every subscriber have finished. Stopped/failed actors deliver their current snapshot before a new subscriber's terminal notification, including after restoration.

## Execution resume

`getPersistedSnapshot()` captures only started/quiescent execution. Actions, startup/resource-outcome inspection, service setup, cancellation and lifecycle cleanup cannot checkpoint a partially committed actor. Restore uses `restoreActor(machine, { snapshot, restore })` with explicit machine version and synchronous application context decoders. It restores configuration/history/completion and child-machine state without entry/action replay. Pending external services require explicit per-path restart approval; pending timers resume paused remaining delays. Terminal instances stay terminal. See [persistence](persistence.md) for ownership, child decoders, JSON limits and write reconciliation.

## Tooling safety

Pure transition helpers and `effects: false` simulation use the same planner. Guards and assignments still execute and must be pure; arbitrary user code cannot be sandboxed by this option. Historical navigation reads recorded snapshots and never resends events or writes. Structural graph JSON carries names and relationships, not executable closures. Import validates data and never evaluates code.

`transition(machine, snapshot, event)` accepts only snapshots from that exact compiled machine. Matching IDs or a `provide`-created model do not establish ownership. Foreign/copied snapshots reject before planner evaluation; execution restoration uses validated checkpoints instead.

Inspection is optional. Guard evidence comes from the actual selection evaluation, not a second invocation. Applications choose bounded retention/redaction and timestamps; disabled inspection does not serialize snapshots. Workbench attachment is local in-process, without a network control endpoint.

## Boundaries

Unsupported configuration fields and invalid targets fail at compilation with definition paths. Events are objects; typed sends require payloads. Untrusted workbench payloads are separately validated. Runtime errors are terminal observable errors, not implicit retries. Provider retries/invalidation belong to one explicit application owner.
