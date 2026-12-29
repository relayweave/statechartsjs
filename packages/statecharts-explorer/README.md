# @relayweave/statecharts-explorer

Read-only review of Relayweave statecharts. The explorer answers, without reading
code: where a machine starts, a representative route to each way it can finish,
which conditions those routes depend on, where it can be knocked off course, and
which transitions a recorded scenario actually takes.

Code stays the source of truth. The explorer never edits a machine, injects
events into a running actor or replays effects; scenario playback reads recorded
frames.

## Run it

Use the CLI from a project that depends on `@relayweave/statecharts-cli`:

```sh
statecharts visualize
```

It discovers `*.machine.ts` exports and `*.scenarios.ts` recordings below `./src`
(configurable in `statecharts.config.json`), records the scenarios, and serves this
package's prebuilt app on `127.0.0.1`. See the
[CLI README](https://github.com/relayweave/statechartsjs/blob/main/packages/statecharts-cli/README.md#statechart-explorer) for flags,
configuration and the trust boundary, and
[scenarios](https://github.com/relayweave/statechartsjs/blob/main/docs/verification.md#scenarios) for authoring recordings:

```ts
// src/forms/application.scenarios.ts
import {
  defineScenario,
  serviceCases,
} from "@relayweave/statecharts/verification"
import { applicationMachine, saveDraft } from "./application.machine.js"

const saves = serviceCases(saveDraft, { resolve: [{ receipt: "r-1" }] })

export default defineScenario(applicationMachine, {
  name: "Save on first attempt",
  input: {},
  services: [saves],
  steps: [
    { type: "event", event: { type: "SUBMIT" } },
    { type: "event", event: { type: "SUBMIT" } },
    { type: "resolve", service: 0, outcome: 0 },
  ],
})
```

## What the screen shows

- **Catalogue**: machines grouped by source folder, with scenario counts; an
  amber dot marks a machine without scenarios and a red dot a module that failed
  to load. Search filters names and paths; `⌘K`/`Ctrl+K` opens machine search.
- **Graph**: the compiled graph laid out with ELK and rendered with XYFlow:
  hierarchy, parallel regions, START and END markers, history pseudostates and
  labelled transitions. Transitions a state declares into its own descendants
  (for example a root-level `RESET`) are listed in that state's header. The
  selected path is blue; disruptions are orange with a lightning icon; detours
  are dashed. Layer toggles hide guards, disruptions, detours or parallel
  internals, but never anything on the selected path. Focus dims everything
  else. Selecting a state lists where it arrives from, where it can go
  (including ancestor-declared handlers) and the paths through it.
- **Paths**: one card per _representative_ route — the shortest route to each
  ending and to each single disruption, not every possible path — with route
  chips, ending tone, conditions and coverage. A path is covered when a recorded
  scenario takes every one of its transitions; otherwise it reads **Not covered**
  and offers a copyable `defineScenario` stub. Not covered never means
  unreachable. A machine that cannot reach an ending (no final state, or a
  parallel root whose regions cannot all finish) has no routes.
- **Scenarios**: every recorded scenario with a play button, whether or not the
  machine has routes, and transition coverage: how many of the graph's
  transitions some scenario takes. Transitions no scenario takes are listed and
  drawn dashed in amber while the tab is open, so a branch the representative
  routes leave out is still reviewable.
- **Code**: a read-only view of the machine's source file with line numbers and
  light TypeScript colouring, scrolled to the machine's definition. Selecting a
  state, or a transition in its "Can go to" list, marks the lines that declare it
  when they can be found in the file, and otherwise stays at the machine's start.
  Offered when the source provides `loadSource` (the CLI and the docs explorer
  do).
- **Disruptions / Detours**: error and configured events, transitions into
  failure endings, and back-edges or self-transitions.
- **Scenario travel**: playing a scenario moves a token along the drawn edges of
  its recorded trace: the trail stays drawn, states pop on arrival, shake when a
  disruption lands and ring on reaching a final state; service waits show a
  spinner and timers a countdown labelled with the real delay. Parallel regions
  move one token each. Token style (dot, comet, event chip) and Keep trail are
  saved in the URL and local storage. Playback only reads the recording; scrub,
  pause, speed and restart change a single clock, so the same time always shows
  the same frame.
- **Explore**: walks each representative route, either all at once (one timeline that
  forks where paths diverge; a branch that re-enters a state already on its route
  stops with a loop badge) or one at a time. States heat up with visit counts and
  the panel tracks states, transitions, endings and disruptions reached. When it
  finishes, transitions and states that no route to an ending passes through are
  marked amber — declared, but no ending needs them; that never means
  unreachable. Exiting restores the previous view.

View state (machine, path, state, tab, layers, focus, scenario, step, token style,
trail, code view) lives in the URL, so links reopen the same view. `Esc` closes the state card,
then clears focus; `←`/`→` move to the previous or next arrival and `Space` plays
or pauses while the canvas or scenario bar has focus. With
`prefers-reduced-motion`, playback jumps between arrivals without tokens or effects.

## Entry points

| Export            | Environment      | Contents                                                                                                         |
| ----------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| `.`               | Browser and Node | Route analysis, transition coverage, source lookup, project assembly, JSON validation, view-state URLs and stubs |
| `./server`        | Node             | `startExplorerServer` and `loadExplorerConfig`, used by `statecharts visualize`                                  |
| `./ui`            | React 19         | `Explorer`, `ExplorerSource`, `createHttpExplorerSource`, `ActorInspector` and graph layout                      |
| `./ui/styles.css` | Bundlers         | Explorer styles, offline Geist fonts and XYFlow base styles                                                      |
| `./ui/live.css`   | Bundlers         | `ActorInspector` and `StatechartCanvas` styles                                                                   |

`Explorer` renders against an `ExplorerSource`. The CLI app uses the HTTP source;
the [workbench](https://github.com/relayweave/statechartsjs/tree/main/apps/workbench) embeds the same screen over machines it
imports through Vite, using `createExplorerProject` so discovery and analysis are
identical. Only embedding hosts that offer live tooling set `liveSessionHref`;
the CLI has no live session.

## Using `./ui` in your own app

`statecharts visualize` serves a prebuilt app that bundles its UI libraries, so
running it installs only the server. The `./ui` exports are different: they are
React components and need these peer dependencies in your app:

```sh
npm install react react-dom @xyflow/react elkjs lucide-react
npm install @fontsource-variable/geist @fontsource-variable/geist-mono   # for ./ui/styles.css
```

The statechart core never imports any of them. `ActorInspector`'s `height` takes
pixels or any CSS length; a percentage needs a parent with a definite height.
Import `@relayweave/statecharts-explorer/ui/live.css` once; in
development the canvas warns when the stylesheet is missing or the graph has no
height.

## How paths are derived

Routes are representative, not exhaustive, and describe graph structure rather
than executed behavior. The algorithm (configurations, search, costs,
disruptions, detours and route names) is specified in
[explorer-analysis.md](https://github.com/relayweave/statechartsjs/blob/main/docs/explorer-analysis.md).

## License

[Apache-2.0](https://github.com/relayweave/statechartsjs/blob/main/packages/statecharts-explorer/LICENSE). The prebuilt app in `dist/app` bundles React, XYFlow, elkjs, Lucide icons and the Geist fonts; their licenses ship in `dist/app/THIRD_PARTY_NOTICES.txt`, generated at build time from the bundled packages.
