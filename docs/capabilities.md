# Capabilities

Supported statechart features, integrations and authoring boundaries.

## Supported capabilities

| Area           | Supported contract                                                                                                                                                                                                                             |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authoring      | `createMachine`, `setup`, `setup.extend`, `provide`, typed object events, context/input/output, named and inline actions/guards/delays, invocation inputs, `assign`, `raise`, `emit`                                                           |
| Hierarchy      | Atomic, compound and final states; initial descendants, root handlers, stable IDs, relative/absolute targets, ancestor fallback and forbidden transitions                                                                                      |
| Lifecycle      | Retained ancestors, targetless updates, self-target versus explicit reentry, deterministic exit/action/entry order and causal events                                                                                                           |
| Configuration  | Parallel regions, compatible transitions, deterministic conflict resolution and parallel completion                                                                                                                                            |
| History        | Shallow/deep history, defaults and immutable engine-owned history                                                                                                                                                                              |
| Delivery       | FIFO mailbox, reentrant sends, events queued before `start()`, raised events, `always` settling and cycle diagnostics                                                                                                                          |
| Snapshots      | Synchronous settled snapshots (one per event that changes something observable; unchanged events keep the current snapshot), deep-frozen plain context, status/output/errors, matching, tags, metadata, capability preview and typed `waitFor` |
| Effects        | Injectable clocks, numeric/named/dynamic delays, state-scoped timers and long native delay chunking                                                                                                                                            |
| Services       | Abortable promises, callback streams, invoked child machines, late-result protection and exactly-once local cleanup                                                                                                                            |
| Pure execution | `initialTransition` and `transition`; actors and simulation share the planner                                                                                                                                                                  |
| Inspection     | Versioned structural graph and execution records, ordered/forbidden/targetless conditions and actual guard/conflict evidence                                                                                                                   |
| React          | Explicit owned actor refs, borrowed selectors, equality, commit-only effects, SSR and lifecycle-safe subscriptions                                                                                                                             |
| Query          | Existing QueryClient, finite queries/mutations, reactive observers and shared-consumer ownership                                                                                                                                               |
| Explorer       | Read-only compiled graph review: declared paths to each ending, disruptions/detours, scenario coverage, animated replay of recorded scenarios and Explore over every derived path, via `statecharts visualize` or the workbench                |
| Scenarios      | `defineScenario` records code-owned step sequences on the real engine with controlled services and virtual time; no application effects run                                                                                                    |
| Workbench      | Explorer over example machines; live inspection, event validation, history, sandbox and structural import/export                                                                                                                               |
| Distribution   | ESM core, declarations, packed public entrypoints and measured tree-shaken bundles                                                                                                                                                             |
| Resume         | Versioned JSON checkpoints, context decoders, child-machine recovery, paused timers and explicit pending-work restart consent, `persistCheckpoints` quiescent writer                                                                           |

See [execution](execution-contract.md), [persistence](persistence.md), [inspection](inspection.md) and [verification](verification.md) for the contracts and safety details.

## Authoring and runtime boundaries

- Events are objects only; no string-event shorthand. Runtime event validation is an application boundary; the workbench provides validators for its example event union.
- `setup.events` maps with `event()` / `payload<T>()` infer event unions from one declaration. An explicit event union in `types.events` is an alternative. Descriptors do not validate runtime payloads.
- `setup<Contract>()({ events, actors, actions, guards, delays })` declares `context`, `input`, `output`, `emitted` and optionally an event union without an empty-object assertion. Its second call infers event maps, services and registered names; explicit event unions and maps are mutually exclusive. The existing single-call `types` form remains supported. These compile-time declarations do not validate runtime data.
- Creating an actor computes its pure initial snapshot, including assignments, but does not start imperative effects. Start is explicit. Guards and reducers must be pure; suppression cannot sandbox arbitrary JavaScript.
- Inferred definitions check initial state keys and source-relative targets. Absolute IDs, bare `createMachine` calls, dynamic topology and explicit source generics rely on runtime target validation. Generic reducers or inline completion callbacks may need explicit types. Compilation validates every definition, including history constraints and transition conflicts.
- Lifecycle/reusable actions, guards, delays, eventless handlers and invocation input mappers receive `CausalEvent<Events>` including initialization/completion/error/timer causes. Direct application handlers retain exact event payloads. Required machine input also applies to pure initialization; snapshots and events cannot widen the machine contract.
- Declared context/output require initializers unless their defaults (`{}` / `undefined`) satisfy the contract. Static nullish context is defaulted; use a factory to retain nullish context. Function-valued machine outputs require a mapper returning the function.
- Promise/callback source kinds remain distinct; callback send-back and Query mapper event unions must fit the parent event contract. Promise function outputs are data, not cleanup. Event/case descriptors are constructor-owned. Inferred assignment patches reject primitive, array, function and promise roots; function-valued shorthand fields require a mapper returning the function. Broad/erased types and JavaScript inputs remain runtime-validated.
- Graph JSON is a versioned tooling interchange format. Function names are descriptive only. Import does not reconstruct closures or execute a machine.
- Inspection is local callback delivery, not a hosted transport. Retention/redaction is the recorder's responsibility; workbench retention is bounded.
- Explorer paths are structural: guards are not evaluated, so a declared path is not proof that it can run. A path is covered only when a recorded scenario takes every one of its transitions; "Not covered" never means unreachable.
- `statecharts visualize` executes trusted `*.machine.ts` and `*.scenarios.ts` modules locally and serves loopback-only, read-only data. It exposes no event injection, file-path, or network-open control API.
- Cancellation suppresses late state changes and cooperatively aborts producers. It never promises server rollback. Query cleanup removes the actor's subscription; it does not cancel all consumers by query key.
- Plain objects and arrays in context are deep-frozen at runtime (in place, including objects you pass in), so mutation throws. Class instances, `Map`, `Set`, `Date` and functions are not frozen; keep them immutable yourself.
- Imperative failures retain the previous committed state/context and terminate with error. External effects already performed are not rolled back. Checkpoints reject inside cleanup; pending work remains an explicit application decision.
- Graph transition/timer identities are opaque tuples. Definition identity changes can invalidate older checkpoints.
- Service logic is machine-invoked; standalone promise/callback actor refs and callback `receive`/forwarding are not exposed. Partial wildcard event descriptors and root `onDone` are unsupported and rejected rather than approximated.

### Intentionally unsupported

Unsupported features include SCXML/XML interpretation, durable/distributed/exactly-once orchestration, unrestricted dynamic spawning, serialized continuations or provider caches, hosted collaboration, graphical source editing, MCP, browser extensions and unimplemented framework bindings. Checkpoints have an explicit safety contract in [persistence](persistence.md).

Unknown structural fields and invalid targets produce definition-path diagnostics rather than silently approximating semantics. Package READMEs describe package-specific exports.
