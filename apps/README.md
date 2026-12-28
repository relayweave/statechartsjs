# Applications

[`workbench`](workbench) is the local React/Vite XYFlow application. Run `pnpm run build`, then `pnpm --filter @relayweave/workbench dev --host 127.0.0.1`.

It opens the read-only explorer over its example `*.machine.ts` / `*.scenarios.ts` modules, and keeps live inspection, read-only history and sandbox simulation one **Live session** away. Graph rendering/layout dependencies never enter the core package bundle.

[`docs`](docs) is the documentation site: Fumadocs on TanStack Start, prerendered to static files. Its examples are typechecked, tested snippets and its live demos run the real engine. See its [README](docs/README.md).
