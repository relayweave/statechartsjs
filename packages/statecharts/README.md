# @relayweave/statecharts

A TypeScript statechart runtime: describe a workflow as a machine, run it as an
actor, and ask its snapshot what is allowed. Zero production dependencies; ESM,
ES2022, Node 22+, TypeScript 5.5+ and modern browsers.

## Install

```sh
npm install @relayweave/statecharts
```

<!-- UNRELEASED: remove this note when the packages are published to npm. -->

> **Not published yet.** The install above fails with a 404 until the first
> release. To try the package now, build and pack it in a clone of this repository:
>
> ```sh
> git clone https://github.com/relayweave/statechartsjs
> cd statechartsjs
> pnpm install && pnpm run build
> pnpm --filter @relayweave/statecharts pack --pack-destination ~/relayweave-packs
> ```
>
> Then, in your own project (not the clone), install the tarball. [Installation](https://github.com/relayweave/statechartsjs/blob/main/apps/docs/content/docs/getting-started/installation.mdx) shows how to create a project.
>
> ```sh
> npm install ~/relayweave-packs/relayweave-statecharts-[0-9]*.tgz
> ```

<!-- END UNRELEASED -->

The package is ESM-only. In a CommonJS project Node fails with
`ERR_PACKAGE_PATH_NOT_EXPORTED`; set `"type": "module"` in `package.json`.

## Quickstart

Define a machine. Its `SUBMIT` event is guarded: it applies only once the draft
has a title.

`review.ts`

```ts
import { assign, event, payload, setup } from "@relayweave/statecharts"

export const reviewMachine = setup<{ context: { title: string } }>()({
  events: {
    EDIT: payload<{ title: string }>(),
    SUBMIT: event(),
    APPROVE: event(),
    REJECT: event(),
  },
}).createMachine({
  id: "review",
  context: { title: "" },
  initial: "drafting",
  states: {
    drafting: {
      on: {
        EDIT: {
          actions: assign(({ event: edit }) => ({ title: edit.title })),
        },
        SUBMIT: {
          guard: ({ context }) => context.title.trim().length > 0,
          target: "inReview",
        },
      },
    },
    inReview: {
      on: {
        APPROVE: "published",
        REJECT: "drafting",
      },
    },
    published: { type: "final" },
  },
})
```

Run it as an actor and read its snapshots:

`run.ts`

```ts
import { createActor } from "@relayweave/statecharts"
import { reviewMachine } from "./review"

const actor = createActor(reviewMachine)

actor.subscribe((snapshot) => console.log(snapshot.value))
actor.start()

actor.send({ type: "SUBMIT" }) // ignored: the guard rejects an empty title
actor.send({ type: "EDIT", title: "Statecharts 101" })
actor.send({ type: "SUBMIT" })
actor.send({ type: "APPROVE" })

const snapshot = actor.getSnapshot()

console.log(snapshot.matches("published"), snapshot.status)
actor.stop()
```

```text
drafting
drafting
inReview
published
true done
```

Run it with `npx tsx run.ts`. `"drafting"` prints twice: once for `start()` and
once for the `EDIT` that changed the title. The `SUBMIT` that the guard rejected
changed nothing, so subscribers were not notified.

## Learn more

The [documentation](../../apps/docs/content/docs) is organised by what you want
to do:

- **Learn:** [Installation](../../apps/docs/content/docs/getting-started/installation.mdx),
  the [quickstart](../../apps/docs/content/docs/getting-started/quickstart.mdx) and
  a [React app tutorial](../../apps/docs/content/docs/getting-started/first-app.mdx).
- **Understand:** the [concepts](../../apps/docs/content/docs/concepts/index.mdx)
  explain states and transitions, actors, context, hierarchy, the execution model,
  services, time, persistence and verification.
- **Do a task:** [guides](../../apps/docs/content/docs/guides/index.mdx) for typing
  machines, calling APIs, testing, React, TanStack Query, checkpoints and the
  explorer.
- **Look it up:** the [reference](../../apps/docs/content/docs/reference/index.mdx)
  lists every export, option and field.

## What the package contains

- **Authoring.** `setup<Contract>()({ events, actors, actions, guards, delays })`
  declares context, input, output and event types, then `.createMachine(...)`
  checks initial states and relative targets at compile time. `event()` and
  `payload<T>()` declare events; `EventFrom<typeof machine>` extracts the union.
  `machine.provide` replaces implementations without changing the definition.
- **Actors.** `createActor(machine, options)` returns an actor with `start`,
  `send`, `subscribe`, `getSnapshot` and `stop`. `waitFor(actor, predicate)`
  resolves on the first snapshot that matches.
- **Services and time.** `fromPromise` and `fromCallback` run work owned by a
  state: leaving the state aborts it and drops late results. `after` accepts
  numeric, named and dynamic delays on an injectable `Clock`.
- **Persistence.** `getPersistedSnapshot()` and `persistCheckpoints` capture
  versioned JSON; `restoreActor` resumes it with context decoders and explicit
  approval to restart pending services (read-only services declare
  `restartSafe: true`). The restore code ships only if you import it.
- **Pure planning.** `initialTransition` and `transition` return the next
  snapshot and the effects without running them.
- **Inspection.** `getGraph()` and `parseGraph` exchange the structural graph
  (protocol version 2); the `inspect` option emits execution records.
- **Verification.** `@relayweave/statecharts/verification` provides
  `defineCheck`, `checkMachine`, `serviceCases` and report formatting. The root
  export does not import it. Use `@relayweave/statecharts-cli` to run checks.

## Behavior to know

- Creating an actor computes its initial snapshot; `start()` runs effects. Events
  sent before `start()` are queued. Stopped, done and failed actors ignore sends
  and cannot restart.
- Each event is processed to completion, FIFO. An event that changes something
  publishes exactly one settled snapshot; an event that changes nothing
  observable (unhandled, rejected by a guard, forbidden, or a targetless
  transition without assignment) keeps the current snapshot and notifies no
  subscriber. A new snapshot object therefore means something changed.
- Guards and assignments are synchronous and pure. Plain objects and arrays in
  context are frozen: return changes from `assign` instead of mutating.
- Do asynchronous work in a service. A throwing action, guard or assignment
  puts the actor in the `"error"` status with the thrown value in
  `snapshot.error`. Without a subscriber `error` callback it is also reported to
  the host through `reportError`, or `console.error`.
- Cancellation is cooperative. It aborts your side of a request and never rolls
  back a write the server accepted.
- TypeScript types are not runtime validation. Validate untrusted payloads and
  restored data at the boundary.

Guarantees and exclusions are specified in the repository contracts:
[capabilities](../../docs/capabilities.md),
[execution](../../docs/execution-contract.md),
[persistence](../../docs/persistence.md),
[inspection](../../docs/inspection.md),
[verification](../../docs/verification.md) and
[edge cases](../../docs/edge-cases.md). See the
[HTTP save pilot](../../examples/services/src/http-pilot.ts) for retry and resume
with real I/O.

## License

[Apache-2.0](LICENSE)
