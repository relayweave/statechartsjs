# @relayweave/statecharts-react

Thin React hooks for the public `@relayweave/statecharts` actor API.

## Install

```bash
pnpm add @relayweave/statecharts @relayweave/statecharts-react react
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
> npm install ~/relayweave-packs/relayweave-statecharts-[0-9]*.tgz ~/relayweave-packs/relayweave-statecharts-react-[0-9]*.tgz
> ```

<!-- END UNRELEASED -->

React is a peer dependency. The adapter does not add React to the core runtime.

## Owned actors

`useActorRef(machine, options)` creates an actor during render but starts it only
after commit. Its actor is stopped after the owning component is actually
unmounted. The component keeps the first machine it receives and its actor for
its whole life, so define the machine at module scope, or build it once with
`useState(() => …)`; a machine created in the render body is ignored and logs a
development warning. Give the component a new `key` to replace the machine.
Options initialize the actor once; inline option objects do not restart it. A React
`Activity` hidden tree retains its actor, context, actor-owned subscriptions, pending
writes, and invoked services; revealing it does not restart services or replay entry
actions. Restored actors follow the same lifetime policy, including under
StrictMode. Server rendering may read the restored snapshot but does not start
the actor.

```tsx
const actor = useActorRef(machine, { input: { orderId } })
const status = useSelector(actor, (snapshot) => snapshot.value)
```

Pass ordinary input or a checkpoint as the initial options, never both:

```tsx
const actor = useActorRef(machine, {
  snapshot: checkpoint,
  restore: { context: decodeOrderContext },
})
```

Options may be a function, `useActorRef(machine, () => options)`, which runs once
when the actor is created: read and parse a stored checkpoint there instead of
on every render. The decoder runs when the actor is created, so keep it pure;
React may create and discard an actor during an abandoned render. No actor effects start until
the committed component's passive effect.

Events sent before the actor starts (for example from a child component's
effect, which runs before its owner's) are queued and delivered when it starts.

`useMachine(machine, options)` is the convenience form returning
`[snapshot, send, actor]`. Its snapshot changes identity only when an event
publishes a new snapshot, so events that change nothing do not re-render; use `useSelector` to render only what you need.

## Failures

An actor that fails ends with `status: "error"` and `snapshot.error`. Select
them with `useSelector` to show the failure in place, or call
`useThrowOnError(actor)` in the owning component to rethrow it to the nearest
error boundary. Reset the boundary with a new `key` on the owner, which creates
a new actor.

## Borrowed actors

`useSelector(actor, selector, compare?)` subscribes to an existing actor. It
applies `Object.is` by default and only notifies React when the selected value
changes; pass `compare` for object or array selections. It never starts or stops the borrowed actor; unmount removes only this
component's subscription.

Hooks read the actor's current snapshot during server rendering and subscribe
after hydration. Actor creation is pure; no actor effects run during render or
on the server.

## License

[Apache-2.0](LICENSE)
