# Edge cases and application responsibilities

The runtime handles the execution cases below, but cannot infer application policy for durable external effects or untrusted persisted data.

## Covered behavior

- Hierarchy, parallel configurations, history, transition conflicts, guard fallback and forbidden handlers.
- Retained/reentered lifecycle scopes, FIFO and reentrant events, eventless settling, completion and causal event identity.
- Timer ownership, synchronous service setup races, cancellation, late-result suppression and exactly-once local cleanup.
- Events sent before `start()` (queued in order), sends after stop/done/error (ignored) and deep-frozen plain context.
- Checkpoint validation, child recovery, paused timers, explicit pending-work approval and terminal restoration.
- React ownership, Query observer detachment, history/sandbox write isolation and structural graph validation.

These behaviors have automated tests and bounded scenarios; coverage does not establish every possible graph or scheduler interleaving.

## Application-owned safety

| Situation                                                                   | Application responsibility                                                                                                               |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Context holds class instances, `Map`, `Set` or `Date`                       | These are not frozen. Treat them as immutable or replace them, and prefer plain data so earlier snapshots cannot change.                 |
| Server may commit before the client receives confirmation                   | Persist an operation ID and reconcile with the server or use backend idempotency before approving a retry. Cancellation is not rollback. |
| Multiple tabs/processes may restore the same checkpoint                     | Use application-level leases, revisions or compare-and-swap. A valid checkpoint is not a single-writer lock or freshness proof.          |
| Stored JSON contains forged context, invocation input or authorization data | Authenticate storage and decode domain relationships and pending inputs. Structural validation is not authorization.                     |
| Code, schemas, services or credentials change                               | Change the machine version and provide migration/reconciliation policy; structural identity cannot inspect function behavior.            |
| A timer represents a real-world deadline                                    | Persist an absolute deadline and reconcile on reconnect. Restored timers pause offline and do not model business calendars.              |
| Query cache or optimistic state changes during recovery                     | The application-owned QueryClient remains responsible for cache, retry and invalidation policy; checkpoints do not serialize it.         |

Large or adversarially nested imported data may require application-level size and resource limits. Execution checkpoints do not serialize JavaScript continuations, provider caches or server transactions. Exactly-once external workflows are outside the runtime contract.
