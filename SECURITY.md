# Security policy

## Supported versions

Security fixes land in the latest released minor version of each `@relayweave/statecharts*` package.

## Reporting a vulnerability

Report vulnerabilities privately through GitHub: **Security → Report a vulnerability** on this repository. Do not open a public issue, discussion or pull request.

Include the affected package and version, a reproduction and the impact you observed. You will get an acknowledgement within 5 business days and a status update at least every 14 days until the report is resolved. Fixed vulnerabilities are disclosed through a GitHub security advisory once a release is available.

## Scope

In scope: the published packages and the explorer server they ship.

Documented trust boundaries are not vulnerabilities on their own:

- `statecharts check` and `statecharts visualize` execute local `*.check.ts`, `*.machine.ts` and `*.scenarios.ts` modules. They are not a sandbox; only run files you trust.
- The explorer server binds to `127.0.0.1` and is not an authorization boundary against other local processes.
- Guards, assignments and `effects: false` do not sandbox impure user code.
- TypeScript event and context types do not validate runtime data; validating untrusted input is the application's responsibility.

A bypass of a documented boundary, such as the explorer server accepting a foreign `Host` header, a cross-origin POST or a page-supplied file path, is in scope.
