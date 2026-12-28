# @relayweave/statecharts-query

Framework-neutral actor services backed by an application-owned
`@tanstack/query-core` `QueryClient`. The adapter has no React dependency.

## Install

```bash
pnpm add @relayweave/statecharts @relayweave/statecharts-query @tanstack/query-core
```

<!-- UNRELEASED: remove this note when the packages are published to npm. -->

> **Not published yet.** The install above fails with a 404 until the first
> release. To try the packages now, build and pack them in a clone of this repository:
>
> ```sh
> git clone https://github.com/relayweave/statechartsjs
> cd statechartsjs
> pnpm install && pnpm run build
> pnpm --filter "./packages/*" exec pnpm pack --pack-destination ~/relayweave-packs
> ```
>
> Then, in your own project (not the clone), install the tarballs in one
> command. [Installation](https://github.com/relayweave/statechartsjs/blob/main/apps/docs/content/docs/getting-started/installation.mdx) shows how to create a project.
>
> ```sh
> npm install ~/relayweave-packs/relayweave-statecharts-[0-9]*.tgz ~/relayweave-packs/relayweave-statecharts-query-[0-9]*.tgz @tanstack/query-core
> ```

<!-- END UNRELEASED -->

In a React app that uses `@tanstack/react-query`, leave out `@tanstack/query-core`
and pass the client from `useQueryClient()`: the factories accept a
`QueryClient` from `@tanstack/query-core` 5.95.2 or later, whichever copy of
query-core created it. Older 5.x clients are not supported: the observers this
package creates call `Query` members that clients before 5.91.2 lack, and fail
when the two copies differ, and 5.91.0 to 5.95.1 ship declarations that import
packages they do not depend on.

Create the `QueryClient` at the application composition root and pass it to the
service factory. Query keys, cache policy, retry behavior and mutation policy
remain owned by TanStack Query.

## One-shot query

```ts
const loadOrder = fromQuery(queryClient, {
  queryKey: ["order", orderId],
  queryFn: ({ signal }) => api.loadOrder(orderId, signal),
})
```

Use `loadOrder` as an invoked promise actor. It only reads, so a restored actor
restarts it without approval (`fromQueryObserver` likewise). It calls `QueryClient.fetchQuery`,
so cache hits resolve immediately and query retry/staleness behavior follows
the supplied Query options. It does not cancel shared queries when an actor
exits.

An already-aborted invocation does not start a fetch. After a fetch starts,
leaving its state does not cancel it: the cache and any other consumers remain
Query-owned. QueryClient handles synchronous query-function values, throws,
and thenables using its normal retry/error policy; the adapter adds no retry
layer.

## Reactive resource

`fromQueryObserver(client, options, mapResult)` creates a scoped
`QueryObserver` subscription and maps each actual result to a typed domain
event. Map `data`, `error`, `status`, and `fetchStatus` as required by the
machine; cached data remains available during background refetches and
background errors. Exiting the state or aborting its invocation unsubscribes
only that actor's observer. Other observers and cached data remain intact.
If `mapResult` throws, the invocation is cleaned up and the error follows the
machine's invoked-service `onError` path; it is not allowed to escape a later
Query cache notification.

## Finite mutation command

`fromMutation(client, { mutation, mapResult? })` invokes one
`MutationObserver` command with variables as actor input. `mapResult` receives
updates from `pending` onward; the initial `idle` result is not delivered. Configure retries
explicitly in `mutation`. An already-aborted invocation does not start the
command. Once started, aborting or leaving the state detaches this actor's
observer, but does not claim to cancel or roll back a server mutation. A
successful mutation commits independently from post-commit invalidation: when
supplying `invalidate`, also supply `onInvalidationError(error)` to map failures
into an event from the machine's event domain. Invalidation failure does not
turn the committed mutation into a failed command. Mapper failures use the
invocation's `onError` path.

Factories retain their source kind: queries/mutations are promise actors; observers
are callback actors. Observer, mutation-result and invalidation-error mappers infer
their literal event unions. Invoking them requires the parent to accept every
mapped event and its payload. Prefer inference; when specifying all mutation data
generics explicitly, also specify mapper-result/event generics (`Result | undefined`
for conditional emission) because TypeScript does not infer omitted trailing type
arguments. A mapper returning only `undefined` contributes no events to the source.

## License

[Apache-2.0](LICENSE)
