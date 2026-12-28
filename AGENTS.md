# Relayweave Statecharts

Read `docs/DEVELOPMENT_RULES.md` before changes.

- Independent pure-TypeScript statechart runtime.
- Zero production dependencies in core; ESM/tree-shaking verified on real bundles.
- Vitest behavioral tests; never hide failed semantics or empty suites.
- Oxlint/Oxfmt and existing pnpm/Turbo/package/release conventions only.
- Separate pure transitions from lifecycle/effects, framework bindings and providers.
- Optional Query integration accepts the application's existing client.
- A runnable XYFlow workbench using the real engine is mandatory.
- No copied or vendored third-party source.
- No sibling/global configuration edits, remote creation, pushes, publishing or changes to external infrastructure unless explicitly requested.
- CI stages releases and a maintainer approves them on npm; never approve, publish or reject package versions.
- Report only commands and results actually observed, with the exact checks run; no placeholders or fake implementations.
