# Contributing

Thanks for helping improve Relayweave Statecharts. Read the [development rules](docs/DEVELOPMENT_RULES.md) before changing code; they define the contracts every change must preserve.

## Before you start

- Questions: ask in [Discussions](SUPPORT.md) rather than opening an issue.
- Bugs: open an issue with a minimal machine definition, the events you sent and the snapshot you expected.
- Features: open an issue first. Check the [capabilities](docs/capabilities.md) page; some features are intentionally unsupported.
- Security reports: follow [SECURITY.md](SECURITY.md), never a public issue.

## Setup

Development needs Node 24 or later and pnpm 11.9.0. [`mise.toml`](mise.toml) and [`.node-version`](.node-version) pin Node 24; with [mise](https://mise.jdx.dev) run `mise install`, otherwise use any version manager that reads `.node-version`. The published packages support Node 22 and later, and CI also runs their tests on Node 22.

```sh
pnpm install
pnpm run build
```

Contributing from Windows is untested; use WSL if a script misbehaves.

`pnpm install` installs Git hooks:

- `pre-commit` formats and lints staged files.
- `commit-msg` validates the message with commitlint.
- `pre-push` runs `pnpm run verify:affected`: lint and format everywhere, then typecheck and tests for the packages changed since the branch's upstream (or `origin/main` for a new branch) and everything that depends on them. A change to `packages/statecharts` affects every package, so expect about a minute; CI runs the same checks again. Skip the hooks for one command with `LEFTHOOK=0 git push`, and rely on `pnpm run check` instead.

## Checks

| Command                     | Runs                                                     |
| --------------------------- | -------------------------------------------------------- |
| `pnpm run quality`          | Oxlint and Oxfmt                                         |
| `pnpm run typecheck`        | TypeScript across workspaces                             |
| `pnpm run test`             | Vitest suites                                            |
| `pnpm run check`            | Lint, format, typecheck, tests, build and package checks |
| `pnpm run verify:artifacts` | Packed-tarball consumer, runtime and bundle-size proof   |

To work on one package, run its scripts through a filter, for example `pnpm --filter @relayweave/statecharts test` or `pnpm --filter @relayweave/statecharts-react typecheck`. Append Vitest arguments directly to select tests: `pnpm --filter @relayweave/statecharts test actor` runs only test files whose path contains `actor` (a `--` separator would be passed to Vitest literally and disable the filter). Packages consume each other's built output, so run `pnpm run build` after pulling changes in a dependency.

CI runs quality, typecheck, test, build and package checks on every pull request, plus the packed-artifact proof on Node 24 and Node 22. Run `pnpm run verify:artifacts` yourself when a change touches exports, build output or package contents.

## Changes

- Test consumer-visible behavior, type contracts, lifecycle ordering and failure paths. Use controlled services and injected clocks; no sleeps or wall-clock timing.
- Changes to public exports, execution semantics or persisted protocols need matching tests and updates to the contracts in [`docs/`](docs).
- Keep `packages/statecharts` free of runtime dependencies and framework imports.
- Do not copy third-party source.

## Commits and pull requests

Commit messages and pull request titles follow [Conventional Commits](https://www.conventionalcommits.org/) and are checked by commitlint. Release notes and versions are generated from them, so do not edit `CHANGELOG.md` files by hand.

- `feat:` adds a capability (minor release).
- `fix:` corrects behavior (patch release).
- `feat!:` or a `BREAKING CHANGE:` footer marks an incompatible change. Below 1.0.0 it releases a minor version; from 1.0.0 it releases a major version.
- `docs:`, `test:`, `refactor:`, `chore:` and `ci:` do not release on their own.

Keep each pull request to one concern and fill in the template.

## License

By contributing, you agree that your contributions are licensed under the [Apache License 2.0](LICENSE), as described in section 5 of the license.
