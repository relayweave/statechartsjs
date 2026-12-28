# Packages

Public entrypoints:

- [`@relayweave/statecharts`](statecharts): independent compiler, planner and actor runtime.
- [`@relayweave/statecharts-react`](statecharts-react): owned actor refs and borrowed selectors.
- [`@relayweave/statecharts-query`](statecharts-query): optional services using an existing QueryClient.
- [`@relayweave/statecharts-explorer`](statecharts-explorer): path analysis, scenario coverage, the explorer UI and its loopback server.
- [`@relayweave/statecharts-cli`](statecharts-cli): `statecharts check` and `statecharts visualize`.

Core never imports frameworks, caches, graph renderers, applications or repository tooling. All consumers use declared package exports. [Capability matrix](../docs/capabilities.md).
