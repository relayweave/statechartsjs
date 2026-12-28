# Docs site

The documentation site for Relayweave Statecharts: [Fumadocs](https://fumadocs.dev)
on TanStack Start, prerendered to static files.

```sh
pnpm exec turbo run build --filter=@relayweave/docs...   # packages + site
pnpm --filter @relayweave/docs dev                       # http://127.0.0.1:3000
pnpm --filter @relayweave/docs test                      # snippets + link checks
pnpm --filter @relayweave/docs typecheck
```

- `content/docs/`: MDX pages; `meta.json` orders the sidebar.
- `snippets/`: typechecked, tested code included into pages by region.
- `src/components/`: `MachineDemo` and `MachineDiagram` run and draw machines
  with the real engine.

The build writes `.output/public`, including `llms.txt`, `llms-full.txt`, a
Markdown copy of every page and Open Graph images. `pnpm preview` serves it with
Wrangler; `pnpm deploy` publishes it to Cloudflare Workers static assets.

See [CONTENT_PLAN.md](CONTENT_PLAN.md) for structure and authoring rules.
