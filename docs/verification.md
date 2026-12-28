# Bounded statechart verification

This is local development tooling for checking explicit requirements over bounded scenarios.
Write requirements against the actual machine, supply finite environment examples,
and run the same deterministic check locally and in CI.

## Run the included real-machine check

```sh
pnpm exec turbo run build --filter=@relayweave/statecharts-cli...
pnpm run check:statecharts
pnpm run check:statecharts --out verification-report.json
```

The included [HTTP review/save check](../examples/services/src/review.check.ts)
uses the existing application machine, including its reviewed command, provider
completion/error paths, retry, navigation and late-result suppression. It never
calls an HTTP server or QueryClient. The package CLI is installed as a development
dependency with `pnpm add -D @relayweave/statecharts-cli`; use `pnpm exec statecharts check`.
Node 24+ is required for the CLI. Browser-safe verification targets the core package's ES2022 baseline.

## Author a check

A trusted local `*.check.ts` file default-exports one definition or a nonempty array:

```ts
import { setup, assign } from "@relayweave/statecharts"
import { defineCheck } from "@relayweave/statecharts/verification"

const machine = setup({
  types: {} as {
    context: { approved: boolean }
    events: { type: "APPROVE" } | { type: "EDIT" } | { type: "PUBLISH" }
  },
}).createMachine({
  context: { approved: false },
  initial: "editing",
  states: {
    editing: {
      on: {
        APPROVE: { target: "reviewed", actions: assign({ approved: true }) },
      },
    },
    reviewed: {
      on: {
        EDIT: { actions: assign({ approved: false }) },
        PUBLISH: {
          target: "published",
          guard: ({ context }) => context.approved,
        },
      },
    },
    published: { type: "final" },
  },
})

export default defineCheck(machine, {
  name: "Publishing requires current approval",
  events: [{ type: "APPROVE" }, { type: "EDIT" }, { type: "PUBLISH" }],
  invariants: {
    "Published documents require approval": (snapshot) =>
      !snapshot.matches("published") || snapshot.context.approved,
  },
  bounds: { depth: 3, executions: 1000 },
})
```

Remove the publication guard and this requirement fails after APPROVE, EDIT,
PUBLISH. Requirements are assertions, not runtime guards: they do not prevent or
repair an invalid transition. `checkMachine(machine, options)` runs a definition
programmatically; `defineCheck` packages it for the CLI. Required machine input
requires `inputs: [...]`; optional input defaults to one `undefined` input.
Event and provider payload types remain checked. Inputs, events, context and
provider examples must be inert JSON data (omitted/undefined initial input and
void promise results are supported). Check predicates must synchronously return
booleans. Empty requirements and empty input domains are errors, not successful checks.

## Controlled async environments

Bind examples to the actual actor-logic object used by the machine:

```ts
import { serviceCases } from "@relayweave/statecharts/verification"
import { fromPromise, fromCallback } from "@relayweave/statecharts"

const saveLogic = fromPromise(async () => ({ receipt: "saved-1" }))
const subscriptionLogic = fromCallback<{ type: "DATA"; value: number }, void>(
  ({ sendBack }) => {
    sendBack({ type: "DATA", value: 0 })
  },
)

const services = [
  serviceCases(saveLogic, {
    resolve: [{ receipt: "saved-1" }],
    reject: ["Service unavailable"],
  }),
  serviceCases(subscriptionLogic, {
    startup: [{ type: "DATA", value: 0 }],
    emit: [{ type: "DATA", value: 1 }],
    error: ["Connection closed"],
  }),
]
```

Promise sources use finite resolve/reject cases. Callback sources use repeated
emit/error cases; `startup` emits synchronously before disposer registration.
Cases are typed from their source. Child machines run through the actual runtime,
recursively controlling their external services. Every invoked promise/callback
must have declared cases; missing environments produce **incomplete**, even when
an application handler could otherwise swallow that error. Empty outcome lists
explicitly model a service that remains pending.

Exploration includes service completion after cancellation/reentry/stop, so the
runtime's real invocation-token and abort checks—not synthetic done events—decide
whether late results can change state. `stop: true` includes stopping an active actor.
Timers run on an injected virtual clock by default. Each timer operation advances
to and fires the next scheduled callback; equal-deadline callbacks retain registration
order, with event/service interleavings explored between them. `timers: false`
explicitly excludes timer firing from the scope.

Invariants receive `(snapshot, observation)`. The observation includes virtual
time, the current operation, service input/abort/settlement/disposal data, and
actual transition/guard/service/timer inspection. Instrumentation does not probe
guards a second time. `snapshot.can()` in your own predicate still explicitly
evaluates guards, so avoid using it with impure implementations.

## Scenarios

Scenarios record an explicit, typed sequence for read-only review:

```ts
import {
  defineScenario,
  serviceCases,
} from "@relayweave/statecharts/verification"

export default defineScenario(machine, {
  name: "Reject, retry, and save",
  input: { attempt: 0 },
  services: [
    serviceCases(saveLogic, {
      resolve: [{ receipt: "saved" }],
      reject: ["offline"],
    }),
  ],
  steps: [
    { type: "reject", service: 0, outcome: 0 },
    { type: "event", event: { type: "RETRY" } },
    { type: "resolve", service: 1, outcome: 0 },
  ],
})
```

`defineScenario` validates the name, steps, input/event JSON data, and nominal
`ServiceCases` values synchronously while retaining the exact machine identity.
Its `record()` method replays the steps with the same controlled actor runtime as
verification; `recordScenario(machine, options)` is the direct asynchronous form.
`service: n` selects the nth service invocation created during replay (IDs start
at zero, in invocation order, including repeated invocations of the same source).
`outcome: n` selects index `n` from that service's matching `resolve`, `reject`,
`emit`, or `error` examples array.

Recordings include settled frames and runtime inspection, including actual
transition IDs. A replay mismatch returns `status: "failed"` and its error message
instead of throwing; a machine entering its own error status is still `recorded`,
with that status visible in its frames. Recording suppresses imperative actions
and substitutes controlled service implementations, so application effects and
the original service code are not run. As with checks, importing trusted scenario
modules can execute arbitrary top-level JavaScript; recording is not a sandbox.

## Search and result semantics

The checker breadth-first replays complete prefixes on fresh controlled instances
of the **same actor runtime**. It does not implement another transition interpreter
or merge paths by visible state/context; hidden history, child configurations,
pending timers and invocation generations must not be conflated. It retains at
most the execution-budget frontier plus a sentinel, rather than allocating an
unbounded exponential queue.

`depth` counts application sends, service deliveries, timer callbacks and stop
operations. Each initial input is a depth-zero prefix. `executions` limits the
number of prefixes replayed, not the number of unique mathematical states.
An operation that produces more than 1000 runtime macrosteps is **incomplete**,
with a reentrant-cycle diagnostic; this safety limit never produces a successful result.
Every settled root snapshot publication is checked, including intermediate
publications from synchronous callback bursts. Ignored late deliveries are checked
against the unchanged snapshot too. Transient states inside an `always` macrostep
are not separately asserted as snapshots.

- **bounded**: all supplied prefixes through the declared depth were explored;
  no requirement failed in that scope. This is not universal correctness.
- **violated**: a requirement returned false, or the actor entered execution error.
  The report contains a shortest failing operation sequence in the declared scope.
- **incomplete**: execution budget exhausted, environment missing, predicate threw,
  serialization failed, or execution/replay could not be completed. Never treat it as a pass.

CLI exits are 0, 1 and 2 respectively; usage/loading/no-files/invalid-definition
errors also exit 2. Incomplete/loading errors take precedence over violations.
Inspect stderr and the exit code: a JSON artifact includes reports that ran, not
proof that a file which failed loading was checked. Default discovery skips
node_modules, .git, dist, .tools, .turbo, coverage and symlinks. Only selected
`.check.ts` modules are imported.

## Reproduce and inspect a failure

`replayCheck(machine, options, steps, inputIndex)` executes declared operations
on a fresh controlled instance for a regression test. Extract one non-null step
per distinct `frame.index` from a counterexample. Several settled publications
can share an operation index, including zero for startup. The input index is
stored in the counterexample. Replays use the original trusted definition and
case configuration; imported report JSON is never executable.

For programmatic checks, `checkMachine` returns a report whose event and replay-step
types retain the machine's event contract, so its counterexample steps can be passed
directly to `replayCheck`. Parsed JSON reports intentionally use the broad
`EventObject` boundary: serialization carries no TypeScript payload schema, so
applications must validate/decode parsed event payloads against their machine before
typed replay.

`statecharts check --json` and `--out FILE` produce a version-1 envelope of
version-1 reports. Each report includes the real version-2 compiled graph,
requirements evaluated, declared limits, outcome, and counterexample frames when
applicable. `parseVerificationReport` validates one inert report; unknown versions,
fields, invalid active-state IDs, malformed operations and non-JSON data fail
with paths. Artifacts contain test context and service inputs: use synthetic data
and handle reports as potentially sensitive.

In the workbench, open **Verification**, paste/upload the report or envelope,
and select a report. Frame navigation changes only the read-only artifact view;
it cannot dispatch events, restart services, restore a checkpoint or affect the
attached live actor. The graph highlights actual active states and observed
transitions. Broken/fixed local demos run isolated controlled actors, not the
live application. Context diffs, provider scopes and guard outcomes explain the failure.

## Trust and intentional limits

Check files are trusted executable TypeScript. Importing modules, context factories,
guards, assignments and assertion functions can execute arbitrary JavaScript;
this is **not a sandbox**. They must be pure/deterministic. The verifier suppresses
imperative actions and replaces all external service implementations. It does not
prove the action implementation, actual HTTP API, database, provider cache,
network reliability, or rollback behaviour. Results depend on the supplied payloads
and outcomes. No automatic business-requirement inference is claimed.

There is no unbounded/liveness/fairness proof, arbitrary TypeScript-to-mathematics
translation, checkpoint-resume exploration operation, or independent proof of the
runtime itself. Existing runtime, recovery and provider integration tests remain
Keep requirements reviewed against product intent and verify that each check
detects a deliberately invalid behavior before relying on it.
