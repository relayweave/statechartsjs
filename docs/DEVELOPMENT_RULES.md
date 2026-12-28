# Development rules

## Design and code

- Keep the runtime, pure transition planner and effectful actor interpreter as distinct responsibilities. Adapters and applications consume public package exports; they do not duplicate statechart semantics.
- Maintain a real active configuration for nested and parallel states. Preserve deterministic transition selection, exit/action/entry ordering, FIFO run-to-completion, settled snapshots and causal events.
- Compile and validate definitions at boundaries. Reject unsupported structure and invalid targets with useful paths; do not silently approximate behavior.
- Keep guards and assignments synchronous and pure. Put asynchronous work in scoped services with explicit cancellation and cleanup. Cancellation is cooperative and cannot roll back committed external effects.
- Preserve typed event payloads, readonly snapshots and per-instance context ownership. Treat imported data and external payloads as untrusted; TypeScript types are not runtime validation.
- Prefer cohesive, maintainable TypeScript and existing workspace conventions. Avoid unnecessary allocations and work in hot paths without sacrificing correctness.
- Keep the core independent of UI frameworks, application caches and repository tooling. Optional adapters must use application-owned clients and explicit resource lifetimes.

## Public contracts and documentation

- Keep supported capabilities and intentional exclusions accurate in [capabilities](capabilities.md); document observable execution and recovery behavior in the [execution](execution-contract.md), [persistence](persistence.md), [inspection](inspection.md) and [verification](verification.md) contracts.
- Changes to public exports, execution semantics or persisted protocols require corresponding tests and documentation. Do not imply complete compatibility with another library or conformance to a broader standard.
- Keep examples runnable and honest about their boundaries. Do not claim that bounded verification proves unbounded correctness or external effects.
- Attribute reused third-party code and retain any notices required by its license. Do not include copied source without confirmed permission.

## Quality and operations

- Tests should exercise consumer-visible behavior, type contracts, lifecycle ordering and meaningful failure paths. Use controlled services and injected time for deterministic async tests.
- Run the relevant repository checks for a coherent change and state in the pull request which you ran. See [CONTRIBUTING](../CONTRIBUTING.md#checks).
- Versions, changelogs and npm publishing are maintainer-controlled and generated from conventional commits; see [releasing](releasing.md). Do not edit them by hand.

## Workspace boundaries

- `packages/` contains the published packages, `apps/` contains applications, `examples/` contains consumers and `tooling/` contains repository automation.
- Dependencies flow from applications and examples to packages, never from packages back to consumers. Use declared package exports rather than cross-workspace source imports.
