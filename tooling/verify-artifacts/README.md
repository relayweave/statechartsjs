# Packed-artifact proof

```sh
pnpm run build
pnpm run verify:artifacts          # current toolchain, full surface
pnpm run verify:artifacts:minimum  # supported floors
```

CI runs both on every pull request and push to `main` (`.github/workflows/verify-artifacts.yml`), and the release workflow runs them before publishing.

Packs the core, React/Query adapters and verification CLI using pnpm, installs tarballs plus real framework/provider peers into ignored `.tools/packed-consumer`, then:

1. Typechecks a public consumer, including rejected missing event payloads/string shorthand and verification/provider outcome typing.
2. Runs the packed actor, real React/Query adapters, browser-safe verification subpath and TypeScript-loading CLI executable.
3. Traps timer/network/wall-clock access before module evaluation and pure actor construction.
4. Bundles independent live and pure consumers with esbuild 0.28.2, browser ESM/ES2022, minification, tree shaking, production definitions; records gzip level 9.
5. Rejects external core runtime imports, development-only verifier modules and retained unused helper declarations in a readable companion bundle.
6. Enforces each measured baseline plus a 10% regression allowance from `tooling/verify-artifacts/bundle-baseline.json`.

The script prints byte counts and input paths, stores measurements in the ignored consumer directory and removes its throwaway TypeScript consumer. Bundle size does not establish runtime latency or memory usage.

## Minimum profile

`--profile minimum` installs only the core, React and Query tarballs into `.tools/packed-consumer-minimum`, with the floors recorded in `support-matrix.json`: React and React DOM 18.0.0, `@tanstack/query-core` 5.95.2, `@types/node` 22 and TypeScript 5.5.4 (the installed versions are asserted). It typechecks the same public consumer with that TypeScript without `--skipLibCheck`, so every shipped declaration and the matching `@types/react` are checked too, then runs it (actor, React SSR, Query cache and observer, no-effect import). The CLI, explorer and bundle budgets need the current toolchain and run only in the default profile. CI runs this profile on the minimum Node version. `support-matrix.json` is also checked against the installation page, the README table and the package manifests by the docs snippet test.

TypeScript 5.4 is below the floor: the declarations rely on `NoInfer`, and 5.4 cannot infer a typed invoked-service `input`.

## Boundaries

The proof never publishes or creates a package remote. npm is used only to install local tarballs and public peer dependencies; lifecycle scripts are disabled in the isolated proof.
