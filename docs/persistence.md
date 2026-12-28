# Execution checkpoints and resume

Execution checkpoint version **1** is independent of structural graph protocol **2** and inspection protocol **1**. Graph JSON and timeline snapshots cannot resume execution.

## Public API

`actor.getPersistedSnapshot()` returns detached JSON-safe data. Restore with `restoreActor(machine, { snapshot: unknown, restore: { context } })`, then explicitly `start()` the new actor. An initial input is not required during restoration; combining input and snapshot is rejected by types. Construction validates/decodes but starts no services or timers.

```ts
import {
  assign,
  createActor,
  restoreActor,
  setup,
} from "@relayweave/statecharts"

const machine = setup({
  types: {} as {
    context: { draft: string }
    events: { type: "EDIT"; draft: string } | { type: "REVIEW" }
  },
}).createMachine({
  id: "draft-review",
  version: "1",
  context: { draft: "" },
  initial: "editing",
  states: {
    editing: {
      on: {
        EDIT: { actions: assign(({ event }) => ({ draft: event.draft })) },
        REVIEW: {
          guard: ({ context }) => context.draft.length > 0,
          target: "review",
        },
      },
    },
    review: {},
  },
})
const actor = createActor(machine).start()
actor.send({ type: "EDIT", draft: "Saved locally" })
actor.send({ type: "REVIEW" })
const saved = JSON.stringify(actor.getPersistedSnapshot())
actor.stop()

const restored = restoreActor(machine, {
  snapshot: JSON.parse(saved) as unknown,
  restore: {
    context(value) {
      if (
        typeof value !== "object" ||
        value === null ||
        !("draft" in value) ||
        typeof value.draft !== "string"
      ) {
        throw new TypeError("Invalid draft context")
      }
      return { draft: value.draft }
    },
  },
}).start()
console.log(restored.getSnapshot().matches("review"))
restored.stop()
```

## What is preserved

- Active hierarchy and every parallel region, context, shallow/deep history, completion bookkeeping and terminal output/error.
- Pending state-owned timers with their remaining delay. **Countdowns pause while offline**; downtime is not charged. A timer already fired with a targetless action is not rearmed.
- Active invoked child machines recursively, including their pending timers and resources. Every machine in that tree needs an explicit root `version`.
- Resolved inputs for pending external invocations. Input mappers and initial context/input factories are not called again.

Entry/exit actions, assignments, emitted events, completed services and internal state-completion events are **not replayed**. New subscribers still receive normal current/terminal snapshot delivery. A new external event uses the same independent planner. Restoring an already-completed, stopped or failed checkpoint does not revive it.

After explicitly starting a terminal restore, it can be checkpointed again without restarting resources or replaying effects.

## Pending external work requires explicit consent

The runtime cannot serialize a Promise continuation, server transaction, socket or Query cache. A persisted promise/callback invocation is a record of pending work, not proof that the remote operation has not committed.

`restore.restartInvocations(invocation, context)` must return **true** for each pending external invocation. Otherwise construction rejects the checkpoint before starting resources. The policy receives stable `path`, invocation `id`, named `src`, `logicType`, and captured JSON-safe `input`. Its second argument is the decoded readonly **root context**, including when `path` identifies a nested child's service. Root decoding occurs once, before any restart policy; a decoder failure cannot approve work. Nested paths are arrays of invocation IDs, avoiding ambiguous delimiter parsing. Logic created with `fromPromise(run, { restartSafe: true })` or `fromCallback(run, { restartSafe: true })` declares itself read-only and idempotent (queries, subscriptions); restoring restarts it with its captured input without consulting the policy. The rejection message names the service and explains why approval is needed and how read-only logic opts out.

Validate each captured invocation input in that policy before approving it. Root/child context decoders do not validate a service's separately captured input; TypeScript types cannot authenticate persisted JSON.

Approve only operations the application can safely reconnect/restart. For writes, reconcile the saved operation ID with the server or use an actual backend idempotency guarantee before approving. A confirmation checkbox is informed consent, not an exactly-once guarantee. Query mutations may finish after a waiting actor exits; stopping is not rollback.

Invoked child-machine state itself is resumed rather than restarted. Supply `restore.childContext(value, { path, machineId })` to validate each child's context; missing child decoders reject restoration. The root `context` decoder must return the root machine's actual context type. Decoders and restart policies must be pure and synchronous; Promise-like decoder results reject before resource startup. Validate domain relationships, not only primitive field types.

Compare validated captured input against that decoded context and an already-reconciled operation, rather than reading raw checkpoint fields again:

```ts
restore: {
  context: decodeSaveContext,
  restartInvocations(invocation, context) {
    if (invocation.src !== "save" || !context.command) return false
    const input = parseSaveCommand(invocation.input)
    return input.operationId === context.command.operationId
      && input.operationId === reconciledCommand.operationId
      && sameCommand(input, context.command)
      && sameCommand(input, reconciledCommand)
  },
}
```

Here the application supplies the decoders, full command comparison and server reconciliation; an operation-ID match alone is not payload validation. Reconcile asynchronously **before** calling `restoreActor`, not inside the synchronous policy. The runnable [HTTP pilot](../examples/services/src/http-pilot.ts) uses this contract with both custom and Query services and a server-owned idempotency key.

## Writing checkpoints as the actor runs

`persistCheckpoints(actor, { save, clear, onError })` subscribes to an actor and keeps one stored checkpoint current. It returns a subscription; `unsubscribe()` ends persistence.

- **Quiescent writes.** It captures a checkpoint only once the macrostep chain has finished and every subscriber has run, so another subscriber that sends an event first can never make a write fail. Publications from one chain coalesce into a single write of the latest state. The initial state is written at `start()`.
- **Serialized saves.** `save` may be asynchronous. Saves never overlap; newer states coalesce behind a slow one, and a `done` clear is never overtaken by a pending save.
- **Terminal states.** `stop()` keeps the last written checkpoint, so a stopped actor can be resumed. Done and error call `clear`; an errored or completed actor is not resumable.
- **Failures.** `persistCheckpoints` throws synchronously when the machine has no `version`. Checkpoint capture errors (for example non-JSON context or a clock without `now()`), `save` and `clear` failures go to `onError` and never disturb the actor. Without `onError` they are rethrown asynchronously to the host.

The helper does not decide what is worth persisting or where. Choose a store, validate on read and reconcile pending writes as described below.

## Application-owned tab recovery

For a tab-local pending operation, prefer `sessionStorage` over a shared `localStorage` key. Persist with `persistCheckpoints`, with `clear` removing the key when the operation succeeds, fails terminally or is abandoned; use manual subscriptions only for application-specific recoverable states (for example `snapshot.matches("saving")`) and then checkpoint from a quiescent point. Handle serialization, quota and storage-security failures visibly, through `onError`.

On reload, read/parse as `unknown`, validate with the decoders, reconcile pending writes, then construct and explicitly start a new actor with an approved restart policy. Invalid/stale data must produce a recovery error or an explicit user-owned discard decision, never an automatic fresh actor that hides lost work. Persist operation IDs in context and invocation input; do not keep authentication secrets in the checkpoint.

Tab-local storage limits accidental cross-tab adoption, but duplicated tabs may inherit an initial copy and then diverge. It is not a lock or exactly-once guarantee. Applications needing shared recovery must own leader coordination and server idempotency; the library neither chooses a storage backend nor silently restarts work.

## Lifecycle and clock requirements

Checkpoint the **started, quiescent** actor before calling `stop()`. Startup inspection, timer/service outcome inspection, actions, service setup, abort/disposal callbacks and lifecycle cleanup reject checkpointing while a macrostep or resource scope is being committed/closed. Settled snapshot subscribers can checkpoint only while no mailbox event is pending, and a subscriber that runs after another subscriber's `send` will see that checkpoint rejected; use `persistCheckpoints`, which defers writes until the actor is quiescent. In-process mailboxes, half-executed effects and half-cleaned resources are never silently dropped into a resumable snapshot.

The old actor remains live until its owner stops it. Restore creates fresh invocation scopes/generations; callbacks and promises retained from the old actor cannot mutate the new actor. The application still owns single-writer coordination across tabs/processes.

A custom timer `Clock` must implement `now(): number` with finite, nondecreasing milliseconds to capture remaining time accurately. The default clock uses monotonic platform time. Missing or backwards clock observations reject checkpointing rather than guessing. Timer delays are resolved once; restore uses saved remaining time instead of reevaluating a dynamic delay.

The default clock chunks delays above the native timer maximum, preserving cancellation and remaining-time checkpointing. It does not silently clamp long durations to a near-immediate timeout.

`effects: false` simulation cannot export executable checkpoints. Historical inspection never calls the restore API. The workbench has separate LIVE-only checkpoint controls and structural graph exchange controls.

## Validation and migration

The checkpoint carries protocol version, machine ID, explicit machine version and a structural definition identity. Active ancestors/regions, history descendants, completion sets, terminal status, resource ownership, invocation kinds and timer data are validated before execution. Unsupported fields are rejected with paths. JSON parsing alone is not application schema validation: root and child context decoders remain required.

Changing closure bodies, service semantics, input/context schemas or implementation contracts requires an application machine-version bump. The structural identity is not a cryptographic signature and cannot detect an implementation body change. Version/definition mismatches reject; the application must explicitly migrate data to its new contract before retrying. No automatic migration or source-code evaluation occurs.

Timer/transition identifiers are opaque and now encode their components without delimiter collisions. Graph/checkpoint schemas remain versions 2/1; an affected older checkpoint's compiled-definition identity mismatches and rejects rather than resolving through legacy aliases. Recreate the checkpoint or explicitly migrate it under the application's machine-version/schema policy.

Restored context is deep-frozen in place, so the decoder's returned plain objects and arrays become immutable (class instances are never frozen). Context, invocation inputs, output and thrown data must be losslessly JSON-safe: no functions, undefined properties, nonfinite numbers, negative zero, BigInt, symbols, cycles, sparse arrays, accessors, hidden properties or class instances. The parser never calls getters or `toJSON`. Application encodings belong in JSON data and explicit decoders. Error objects preserve their name/message; stacks, causes and custom Error subclass properties are not persisted. Arbitrary thrown JSON values remain distinct from Error objects.

Checkpoints can contain sensitive context/input/output. Storage, encryption/authentication, byte limits, redaction, retention, migrations and cross-tab locking belong to the application. This is local execution recovery, not durable distributed or exactly-once workflow orchestration.
