# Provider-neutral review

```sh
pnpm run build
pnpm --filter @relayweave/services-example start
```

[`src/flow.ts`](src/flow.ts) defines one finite review/save/error/retry machine. `runReview` provides either a custom promise or `fromQuery` using the application's existing QueryClient. No network/account required. Query keys, cache/retry policy and client lifetime are outside the engine. This one-shot demo uses a deterministic read-style command; real writes should use `fromMutation` with explicit retry/idempotency/invalidation policies.

This consumer demonstrates optional Query integration; those dependencies remain outside the core package. See the [Query adapter](../../packages/statecharts-query) for reactive observers and mutations, and the [workbench](../../apps/workbench) for interactive execution.

For a real write, keep commit and refresh policy explicit with the same client:

```ts
const saveOrder = fromMutation(queryClient, {
  mutation: {
    mutationKey: ["order", "save"],
    mutationFn: ({ id }: { id: string }) => api.saveOrder(id),
    retry: false,
  },
  invalidate: (client) => client.invalidateQueries({ queryKey: ["orders"] }),
  onInvalidationError: (error) => ({
    type: "ORDER_REFRESH_FAILED",
    error,
  }),
})
```

Invoke `saveOrder` as a finite promise actor and handle
`ORDER_REFRESH_FAILED` separately from its `onDone`: invalidation happens after
the server command has committed. Aborting or leaving the invoking state only
detaches its local MutationObserver; it cannot roll back a started write.
Configure retries on the mutation itself and only when the command is safe to
retry.

## HTTP cancellation and recovery example

The same `start` command also runs [`src/http-pilot.ts`](src/http-pilot.ts)
with custom promises and with `fromMutation` on the existing application client.
It starts and closes its own loopback HTTP backend; `fetch` performs real I/O.

The finite form validates before submission, handles a transient 503, retries,
checkpoints after commit but before acknowledgement, navigates away and reconciles
with the server before explicitly approving resume. The restarted command keeps
its operation ID/payload. Concurrent duplicates reuse the receipt; changed data
with the same key receives 409.

[`src/save-machine.ts`](src/save-machine.ts) declares its messages in
`setup.events`, using `payload<Draft>()`, `payload<Pick<SaveCommand, "operationId">>()`
and `event()`. Its public `SaveEvent` type is inferred from the returned machine
with `EventFrom`; the HTTP pilot and [`review.check.ts`](src/review.check.ts)
consume that same contract without a second handwritten union.

The pilot uses typed `waitFor(actor, predicate, { timeout })` for error and restored
completion snapshots. It borrows the actor lifetime; waiting never starts,
stops or replays machine work.

Custom fetch abort and Query observer detachment both leave the server commit
intact. The old producer cannot revive the departed actor. Attempts are not
incremented by restore. Printed results come from actual snapshots and server
records, not a simulated engine.

The backend is an ephemeral in-process Map, not durable production idempotency.
Do not deploy it as an authenticated/durable API or infer exactly-once semantics.
[Checkpoint safety](../../docs/persistence.md) describes recovery limits.
