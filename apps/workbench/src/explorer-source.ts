import {
  createExplorerProject,
  type ExplorerConfig,
  type LoadedModule,
} from "@relayweave/statecharts-explorer"
import type { ExplorerSource } from "@relayweave/statecharts-explorer/ui"
import config from "../statecharts.config.json" with { type: "json" }

// Same discovery convention and config file as `statecharts visualize`.
const root = config.root
const machineModules = import.meta.glob<Record<string, unknown>>(
  "./machines/**/*.machine.ts",
  { eager: true },
)
const scenarioModules = import.meta.glob<Record<string, unknown>>(
  "./machines/**/*.scenarios.ts",
  { eager: true },
)
const sourceText = import.meta.glob<string>(
  "./machines/**/*.{machine,scenarios}.ts",
  { eager: true, query: "?raw", import: "default" },
)
const explorerConfig: ExplorerConfig = {
  disruptionEvents: config.disruptionEvents,
  endings: {},
}

function loaded(
  modules: Readonly<Record<string, Record<string, unknown>>>,
  kind: LoadedModule["kind"],
): LoadedModule[] {
  return Object.entries(modules).map(([path, exports]) => {
    const file = `src/${path.slice(2)}`
    const dir = file
      .slice(root.length + 1)
      .split("/")
      .slice(0, -1)
      .join("/")

    return { file, dir, kind, exports, source: sourceText[path] }
  })
}

async function openInEditor(file: string, line: number): Promise<void> {
  const response = await fetch(
    `/__open-in-editor?file=${encodeURIComponent(`${file}:${line}`)}`,
  )

  if (!response.ok)
    throw new Error(`Could not open ${file} (${response.status}).`)
}

export function createWorkbenchExplorerSource(version: string): ExplorerSource {
  const project = createExplorerProject(
    [
      ...loaded(machineModules, "machine"),
      ...loaded(scenarioModules, "scenarios"),
    ],
    {
      root: `./${root}`,
      pattern: `${root}/**/*.machine.ts`,
      config: explorerConfig,
    },
  )

  return {
    mode: "embedded",
    loadSession: async () => ({
      version,
      root: `./${root}`,
      watching: false,
    }),
    loadCatalog: async () => project.catalog,
    loadMachine: (key) => project.machine(key),
    // Vite's development server owns `/__open-in-editor`; static builds cannot open files.
    ...(import.meta.env.DEV
      ? {
          openFile: (entry) => openInEditor(entry.file, entry.line),
        }
      : {}),
    liveSessionHref: "#/live",
  }
}
