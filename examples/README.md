# Examples

Runnable consumers of the public package APIs:

- [`provider-free`](provider-free): only core installed; typed form/review/save/error/retry with custom services.
- [`services`](services): the same machine contract provided with custom or Query-backed loading.

Build with `pnpm run build`, then run `pnpm --filter @relayweave/provider-free-example start` or `pnpm --filter @relayweave/services-example start`. `pnpm run verify:artifacts` separately typechecks/runs real packed tarballs and measures tree-shaken production bundles.
