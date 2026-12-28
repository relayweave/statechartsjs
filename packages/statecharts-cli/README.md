# @relayweave/statecharts-cli

Run bounded verification checks authored with `@relayweave/statecharts`.

## Install and run

```sh
pnpm add -D @relayweave/statecharts-cli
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
> npm install -D ~/relayweave-packs/relayweave-statecharts-[0-9]*.tgz ~/relayweave-packs/relayweave-statecharts-explorer-[0-9]*.tgz ~/relayweave-packs/relayweave-statecharts-cli-[0-9]*.tgz
> ```

<!-- END UNRELEASED -->

```sh
statecharts check
statecharts check ./src ./examples/my.check.ts
statecharts check --json
statecharts check --out verification-report.json
```

A check file ends in `.check.ts` and default-exports one `CheckDefinition` (created with `defineCheck`) or a non-empty array of definitions. With no paths, the CLI recursively discovers `.check.ts` files under the current directory. It ignores `node_modules`, `.git`, `dist`, `.tools`, `.turbo`, and `coverage`; symbolic links are not traversed. Explicit paths select files/directories rather than importing unrelated source files.

Plain output uses the core report formatter. `--json` prints `{ "version": 1, "reports": [...] }`; `--out FILE` writes the same versioned envelope for import by the workbench. Exit codes: 0 when every report is bounded, 1 when a check is violated, and 2 for incomplete checks or usage, discovery, loading, or invalid-check errors.

Run `statecharts --help` for the commands, `statecharts <command> --help` for a command's flags (`--flag=value` works as well as `--flag value`) and `statecharts --version` for the version.

## Statechart explorer

```sh
statecharts visualize
statecharts visualize --root ./src --port 4300
statecharts visualize --no-open --no-watch
```

The explorer scans recursively below the configured root (default `src`; it must exist, or the command exits with an error) for `*.machine.ts` and `*.scenarios.ts` files, prints its loopback URL and opens the browser unless `--no-open` is passed (if no opener such as `xdg-open` is installed, it says so and keeps serving). Rescans and watcher problems are printed to stderr, and a port that is already taken suggests `--port 0`. Machine files may export multiple Relayweave machines; scenario files default-export a `ScenarioDefinition` or a non-empty array (see [scenarios](../../docs/verification.md#scenarios)). With watching enabled, the explorer rescans and the open page refreshes in place whenever a machine or scenario file changes, a module they import changes (a shared guard, service or helper, including one outside the root), or `statecharts.config.json` changes. Every rescan imports the modules afresh and rereads the config, so edits to `root`, `disruptionEvents`, `endings` and `editor` apply without a restart. If an edited config is invalid, the page shows the error until a valid config is saved. `Ctrl+C` stops the server.

`statecharts.config.json` in the current directory accepts `root` (string), `disruptionEvents` (string array of exact event types), `endings` (final-state IDs or keys mapped to `success`, `failure`, or `neutral`), and `editor` (argv template array with `{file}` and `{line}` substitutions, spawned without a shell). Unknown keys and invalid values are rejected: at startup the command exits with the error; while running, the page shows it. Without `editor`, **Open file** uses a `vscode://file/…` link. See the [explorer](../statecharts-explorer) for what the screen shows and how paths are derived.

## Trust boundary

Check, machine and scenario files are executable TypeScript loaded locally using `tsx`; their top-level code runs, as do check `run()` functions. **This is not a sandbox.** Only run files you trust; they can perform arbitrary operations with your user's permissions. The CLI only imports files selected by the discovery rules above. JSON reports are inert data and do not execute check files.

Scenario recording replaces invoked services with the declared cases and suppresses imperative actions, so the application's services and effects do not run. The explorer server binds only to `127.0.0.1`, rejects foreign `Host` headers and cross-origin or non-JSON POSTs, never accepts file paths from the page, and offers no event injection. That limits network exposure; it is not an authorization boundary against other local processes.

## License

[Apache-2.0](LICENSE)
