# Relayweave Statecharts

TypeScript statechart runtime with React and Query adapters, a read-only statechart explorer, and bounded verification tools. The core has no runtime package dependencies.

## Install

```sh
pnpm add @relayweave/statecharts
pnpm add @relayweave/statecharts-react        # React hooks
pnpm add @relayweave/statecharts-query        # services backed by your QueryClient
pnpm add @relayweave/statecharts-explorer     # embed the explorer UI or its server
pnpm add -D @relayweave/statecharts-cli       # `statecharts check` and `statecharts visualize`
```

Packages are ESM-only: in a CommonJS project Node fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`, so set `"type": "module"` in `package.json`.

<!-- UNRELEASED: remove this note when the packages are published to npm. -->

> **Not published yet.** The commands above fail with a 404 until the first release. To try the packages now, pack them from a clone (see [Installation](apps/docs/content/docs/getting-started/installation.mdx) for the full walkthrough):
>
> ```sh
> git clone https://github.com/relayweave/statechartsjs
> cd statechartsjs
> pnpm install && pnpm run build
> pnpm --filter "./packages/*" exec pnpm pack --pack-destination ~/relayweave-packs
> ```
>
> Then, in your own project (not this repository), install the tarballs in one command:
>
> ```sh
> npm install ~/relayweave-packs/relayweave-statecharts-[0-9]*.tgz
> ```

<!-- END UNRELEASED -->

### Supported versions

Each minimum is installed and exercised in CI. See [Installation](apps/docs/content/docs/getting-started/installation.mdx#supported-versions) for how it is tested.

| Requirement                                             | Minimum | Tested with             |
| ------------------------------------------------------- | ------- | ----------------------- |
| Node.js: core, React, Query and explorer                | 22      | 22 and 24               |
| Node.js: CLI                                            | 24      | 24                      |
| TypeScript                                              | 5.5     | 5.5.4 and 7             |
| `react`: `@relayweave/statecharts-react`                | 18.0    | 18.0.0 and 19           |
| `react` and `react-dom`: explorer                       | 19.0    | 19                      |
| `@tanstack/query-core`: `@relayweave/statecharts-query` | 5.95    | 5.95.2 and a recent 5.x |

## Develop locally

Development requires Node 24+ and pnpm 11.9.0 (`mise install` sets up both). From the repository root:

```sh
pnpm install
pnpm run build
pnpm --filter @relayweave/workbench dev --host 127.0.0.1
```

Open the loopback URL printed by Vite. The workbench opens the explorer on its example machines; **Live session** keeps the interactive tooling.

Once built, review any project's statecharts with the workspace CLI. It discovers `*.machine.ts` exports and `*.scenarios.ts` recordings under `./src` (configurable), then serves the same explorer on loopback:

```sh
pnpm exec statecharts visualize
```

To run the service example:

```sh
pnpm --filter @relayweave/services-example start
```

[`Taskdesk`](apps/taskdesk) is a local single-user application using the core package, React binding, Hono API and SQLite:

```sh
pnpm exec turbo run build --filter=@relayweave/taskdesk...
pnpm --filter @relayweave/taskdesk start
```

The [documentation site](apps/docs) runs locally with the real engine behind its live examples:

```sh
pnpm exec turbo run build --filter=@relayweave/docs...
pnpm --filter @relayweave/docs dev
```

## Core API

```ts
import {
  assign,
  createActor,
  event,
  payload,
  setup,
} from "@relayweave/statecharts"

const machine = setup<{ context: { title: string } }>()({
  events: {
    EDIT: payload<{ title: string }>(),
    REVIEW: event(),
  },
}).createMachine({
  context: { title: "" },
  initial: "editing",
  states: {
    editing: {
      on: {
        EDIT: {
          actions: assign(({ event: message }) => ({ title: message.title })),
        },
        REVIEW: {
          guard: ({ context }) => context.title.length > 0,
          target: "review",
        },
      },
    },
    review: {},
  },
})

const actor = createActor(machine).start()
actor.send({ type: "EDIT", title: "A statechart" })
actor.send({ type: "REVIEW" })
console.log(actor.getSnapshot().matches("review")) // true
actor.stop()
```

Events are objects with required payloads. Unknown structural fields and invalid targets fail with definition paths. Guards and assignments must be pure; actions and services are the effect boundary.

## Workspaces

| Workspace                                                           | Purpose                                                                            |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [`@relayweave/statecharts`](packages/statecharts)                   | Compiled models, transition planning, actors, services, checkpoints and inspection |
| [`@relayweave/statecharts-react`](packages/statecharts-react)       | Owned actor hooks and borrowed selectors                                           |
| [`@relayweave/statecharts-query`](packages/statecharts-query)       | Optional services using an application-owned QueryClient                           |
| [`@relayweave/statecharts-explorer`](packages/statecharts-explorer) | Declared paths, disruptions, scenario coverage and recorded scenario playback      |
| [`@relayweave/statecharts-cli`](packages/statecharts-cli)           | `statecharts check` verification and `statecharts visualize` explorer server       |
| [`Workbench`](apps/workbench)                                       | Explorer over example machines, plus live inspection, history and sandbox          |
| [`Taskdesk`](apps/taskdesk)                                         | Local task app with API, SQLite and execution recovery                             |
| [`Docs`](apps/docs)                                                 | Documentation site with live, tested examples                                      |
| [Examples](examples)                                                | Provider-free and Query-backed consumers                                           |

## Contracts and verification

- [Supported capabilities and exclusions](docs/capabilities.md)
- [Execution and lifecycle](docs/execution-contract.md)
- [Execution checkpoint safety](docs/persistence.md)
- [Graph and inspection protocol](docs/inspection.md)
- [Bounded verification and scenario recording](docs/verification.md)
- [Edge cases and application responsibilities](docs/edge-cases.md)
- [Contributor rules](docs/DEVELOPMENT_RULES.md)

Run a bundled check or verify the repository:

```sh
pnpm run check:statecharts
pnpm run check:statecharts --out verification-report.json
pnpm run quality
pnpm run check
pnpm run verify:artifacts
```

The included check is [`examples/services/src/review.check.ts`](examples/services/src/review.check.ts). Requirements are explored against controlled runtime scenarios within declared bounds; they are not proof of unbounded correctness or external effects. See [verification](docs/verification.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), the [development rules](docs/DEVELOPMENT_RULES.md) and the [code of conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License and release status

Copyright 2026 Ben Sutherland. Licensed under the [Apache License 2.0](LICENSE). The explorer's prebuilt app bundles third-party software listed in `THIRD_PARTY_NOTICES.txt` beside it.

Packages are prepared for npm but not yet published. See [releasing](docs/releasing.md) for how versions are staged and approved.
