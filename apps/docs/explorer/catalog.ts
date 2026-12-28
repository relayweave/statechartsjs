import {
  createExplorerProject,
  type ExplorerProject,
  type LoadedModule,
} from "@relayweave/statecharts-explorer"
import explorerPackage from "@relayweave/statecharts-explorer/package.json" with { type: "json" }
import type { ExplorerSource } from "@relayweave/statecharts-explorer/ui"
import {
  editorMachine,
  orderMachine,
  readerMachine,
  releaseMachine,
} from "@snippets/concepts/hierarchy-and-parallel"
import { retryMachine } from "@snippets/concepts/time-and-delays"
import { noteMachine } from "@snippets/getting-started/first-app/src/note.machine"
import { reviewMachine } from "@snippets/getting-started/quickstart/review"
import * as scenarios from "./scenarios"

// Source text drives the explorer's line numbers for each export.
const sources = import.meta.glob<string>(
  [
    "../snippets/getting-started/{quickstart/review,first-app/src/note.machine}.ts",
    "../snippets/concepts/{hierarchy-and-parallel,time-and-delays}.ts",
    "./scenarios.ts",
  ],
  { eager: true, query: "?raw", import: "default" },
)

function machines(
  file: string,
  exports: Readonly<Record<string, unknown>>,
): LoadedModule {
  return {
    file: `snippets/${file}`,
    dir: file.split("/")[0]!,
    kind: "machine",
    source: sources[`../snippets/${file}`],
    exports,
  }
}

function scenarioModule(
  exports: Readonly<Record<string, unknown>>,
): LoadedModule {
  return {
    file: "explorer/scenarios.ts",
    dir: "scenarios",
    kind: "scenarios",
    source: sources["./scenarios.ts"],
    exports,
  }
}

/** The documentation's machines and their recorded scenarios, as one explorer project. */
export function createDocsExplorerProject(): ExplorerProject {
  return createExplorerProject(
    [
      machines("getting-started/quickstart/review.ts", { reviewMachine }),
      machines("getting-started/first-app/src/note.machine.ts", {
        noteMachine,
      }),
      machines("concepts/hierarchy-and-parallel.ts", {
        orderMachine,
        editorMachine,
        releaseMachine,
        readerMachine,
      }),
      machines("concepts/time-and-delays.ts", { retryMachine }),
      ...Object.values(scenarios).map((definitions) =>
        scenarioModule({ default: definitions }),
      ),
    ],
    {
      root: "./snippets",
      pattern: "snippets/**/*.ts",
    },
  )
}

export function createDocsExplorerSource(): ExplorerSource {
  const project = createDocsExplorerProject()

  return {
    mode: "embedded",
    links: [
      { label: "Documentation", href: "/docs" },
      { label: "Explorer guide", href: "/docs/guides/explore-machines" },
      { label: "CLI reference", href: "/docs/reference/cli" },
    ],
    cliDocsHref: "/docs/reference/cli",
    loadSession: async () => ({
      version: explorerPackage.version,
      command: "npx statecharts visualize",
      root: "./snippets",
      watching: false,
    }),
    loadCatalog: async () => project.catalog,
    loadMachine: (key) => project.machine(key),
    loadSource: async (key) => {
      const found = project.source(key)

      if (!found) throw new Error(`Unknown machine key: ${key}`)

      return found
    },
  }
}
