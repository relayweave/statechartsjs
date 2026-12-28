# Docs content plan

The contract for every page on the docs site: audience, structure, page
templates and the rules that keep examples honest. New pages slot into a section
below and follow its template.

## Audience and promise

- **Primary reader:** a TypeScript developer adding a statechart to an app. They
  know React or Node, not statechart theory, and should never need to read this
  repository's source.
- **Secondary reader:** someone evaluating the library in ten minutes.
- **Promise:** after Getting Started, the reader has a machine running in an
  app. After Concepts, they predict what the runtime will do. Guides and
  Reference are lookup.

Every page answers one sentence: _what can the reader now do or predict?_

## Modes (Diátaxis)

| Mode        | Section         | Reader question                 | Voice                              |
| ----------- | --------------- | ------------------------------- | ---------------------------------- |
| Tutorial    | Getting Started | "Walk me from zero to working." | One happy path, no options         |
| Explanation | Concepts        | "How does it behave, and why?"  | Discursive, diagrams, consequences |
| How-to      | Guides          | "How do I do X?"                | Imperative, numbered, copy-paste   |
| Reference   | Reference       | "What exactly is the surface?"  | Dry, exhaustive, tables            |

Never mix modes on one page. Split and cross-link instead.

## Information architecture

Folder = URL segment; `meta.json` sets order and separators.

```
index                         Introduction
getting-started/
  index                       Overview (cards)
  installation                Packages, requirements, TypeScript settings
  quickstart                  Define, run, observe a machine (exemplar page)
  first-app                   React app with a save service, tested
concepts/
  index                       Overview (cards), reading order
  states-and-transitions      States, events, transitions, guards, targets,
                              targetless, forbidden, wildcard and root handlers,
                              eventless (always), raise
  machines-and-actors         Definition vs actor, start/stop, status,
                              subscribe, snapshots, waitFor, emit/on
  context-and-data            Context, assign, input, output, immutability,
                              factories, runtime validation boundary
  hierarchy-and-parallel      Compound, parallel, final, done, history
  execution-model             Run-to-completion, mailbox, macrostep order,
                              settled snapshots, causal events, failures
  services-and-effects        Actions vs services, fromPromise, fromCallback,
                              child machines, cancellation, late results
  time-and-delays             after, named and dynamic delays, clocks
  persistence                 Checkpoints and resume safety
  inspection                  Graph protocol and live inspection
  verification                Bounded checks and scenarios: what they show
  boundaries                  Unsupported features, app responsibilities
guides/
  index                       Overview (cards)
  typing-machines             setup contracts, event maps, extend, provide,
                              EventFrom
  calling-apis                fromPromise with AbortSignal, retries, errors
  testing                     Pure transitions, injected clocks, waitFor,
                              controlled services
  react                       useMachine, useActorRef, useSelector, SSR,
                              StrictMode, Activity, checkpoint restore
  tanstack-query              statecharts-query with an existing QueryClient
  persist-and-resume          Checkpoint, store, restore, approve restarts
  explore-machines            statecharts visualize, scenarios, coverage
  check-machines              .check.ts files, statecharts check, CI
  inspect-execution           inspect callbacks, the workbench
reference/
  index                       Package map
  core                        Every root export of @relayweave/statecharts
  machine-config              State node and transition fields
  actor-and-snapshot          Actor methods, ActorOptions, Snapshot fields
  verification                @relayweave/statecharts/verification
  graph-protocol              GraphModel v2, InspectionEvent v1
  checkpoints                 Persisted snapshot format and restore options
  react                       @relayweave/statecharts-react
  query                       @relayweave/statecharts-query
  explorer                    @relayweave/statecharts-explorer
  cli                         Commands, flags, config file, exit codes
examples/
  index                       Workbench, Taskdesk, services, provider-free
```

## Sources of truth

The code wins. When a page and the code disagree, fix the page.

| Topic                    | Read                                                             |
| ------------------------ | ---------------------------------------------------------------- |
| Public API and types     | `packages/statecharts/src/index.ts`, `types.ts`, `registered.ts` |
| Execution semantics      | `docs/execution-contract.md`, `packages/statecharts/test/`       |
| Capabilities, exclusions | `docs/capabilities.md`, `docs/edge-cases.md`                     |
| Persistence              | `docs/persistence.md`                                            |
| Graph and inspection     | `docs/inspection.md`                                             |
| Verification, scenarios  | `docs/verification.md`, `packages/statecharts/src/verification*` |
| React, Query, CLI        | Each package's `README.md` and `src/`                            |
| Explorer                 | `packages/statecharts-explorer/README.md`                        |
| Runnable examples        | `examples/`, `apps/workbench`, `apps/taskdesk`                   |

## Code samples

Examples must compile and behave as the prose says.

- Any TypeScript sample longer than three lines that uses the library lives in
  `snippets/<section>/<page>.ts(x)` and is included by region:

  ```mdx
  <include cwd lang="ts" meta='title="review.ts"'>
    snippets/getting-started/quickstart.ts#machine
  </include>
  ```

  Mark regions with `//#region name` and `//#endregion name`. Snippets are
  typechecked with the site (`pnpm --filter @relayweave/docs typecheck`).

- Every behavioral claim in prose (an order, a value, an ignored event, a
  rejection) is asserted in `snippets/<section>/<page>.test.ts`. If the test
  disagrees with your prose, the runtime is right: change the prose.
- Inline fenced blocks are for shell commands, JSON, configuration and short
  type signatures copied from the source.
- Install commands use `npm` fenced blocks; the site renders them as package
  manager tabs.
- Never use real network calls, sleeps or wall-clock timing in snippet tests:
  use controlled promises and an injected `Clock`.

## Components

Available in every page without importing:

| Component                 | Use                                                                 |
| ------------------------- | ------------------------------------------------------------------- |
| `<MachineDemo>`           | Runs a snippet machine live: diagram, state, context, event buttons |
| `<MachineDiagram>`        | Static diagram derived from a machine's compiled graph              |
| `<Mermaid chart={...} />` | Sequence and flow diagrams the graph can't express                  |
| `<Steps>` / `<Step>`      | Numbered tutorial and how-to steps                                  |
| `<Tabs>` / `<Tab>`        | Alternatives, for example two ways to type events                   |
| `<Cards>` / `<Card>`      | Section landings and "Next" links                                   |
| `<Callout type="warn">`   | Footguns; `info` for asides. At most two per page                   |

Import snippet machines into MDX with `import { x } from "@snippets/..."`.
`MachineDemo` needs a machine without required input; its `events` must belong
to the machine's event union. Use demos where clicking teaches something:
guards, hierarchy, parallel regions, history.

## Page templates

**Tutorial:** goal and prerequisites → `<Steps>`, one per action, each showing
the result → what you built → "Next" cards.

**Concept:** one-paragraph answer up front → diagram or demo → sections that
each explain one rule and its consequence → "What this means for you" pitfalls
→ links to the matching guide and reference.

**How-to:** title starting with a verb → when to use it → `<Steps>` →
variations → troubleshooting.

**Reference:** one-line summary → import path → a table or `###` heading per
export with signature, parameters, return value and errors → links to the
concept that explains it.

Frontmatter on every page: `title` and a one-sentence `description`.

## Style

- Second person, present tense, active voice. Short sentences.
- Use the glossary terms exactly: machine, actor, snapshot, state, event,
  transition, guard, action, service (an invoked promise, callback or child
  machine), context, checkpoint, scenario, check.
- Say what a feature does not do where readers would assume it does, for
  example cancellation never rolls back a server write.
- No comparisons with other libraries and no compatibility claims. Describe this
  library on its own terms.
- No marketing adjectives. Show the behavior instead.
- Link the first mention of a concept on each page to its concept page.

## Definition of done

- Page follows its template and passes the style rules.
- Every included region exists; every claim is covered by a passing snippet
  test.
- `pnpm --filter @relayweave/docs test` passes, including the link checker
  (`test/content-links.test.ts`), and `typecheck` passes.
- The page renders in `pnpm --filter @relayweave/docs dev`: demos work and
  diagrams draw.
