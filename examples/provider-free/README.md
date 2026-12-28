# Plain TypeScript, no providers

```sh
pnpm run build
pnpm --filter @relayweave/provider-free-example start
```

Only production dependency: `@relayweave/statecharts`. No React, Query, XYFlow, network, environment variables or API key. The application injects a typed abortable save function. A meaningful form/review/save/error/retry flow preserves required payloads and returns a final receipt. [Source](src/flow.ts).

The sibling [services example](../services) demonstrates replacing a service with optional Query integration; those dependencies do not enter this consumer.
