import { act } from "@testing-library/react"
import type { ReactElement } from "react"
import type { ExplorerCatalog, ExplorerMachine } from "../../src/index.js"
import type { ExplorerSource } from "../../src/ui/Explorer.js"
import { layoutGraph } from "../../src/ui/graph-layout.js"
import {
  ExplorerRuntimeContext,
  type ExplorerRuntime,
} from "../../src/ui/runtime.js"
import { ManualFrames } from "./frames.js"

export interface TestRuntime {
  readonly frames: ManualFrames
  readonly runtime: ExplorerRuntime
  /** Development warnings the components raised, oldest first. */
  readonly warnings: readonly string[]
  /** Wraps `element` so the explorer uses this runtime. */
  readonly provide: (element: ReactElement) => ReactElement
  /** Captures a promise so `settle` awaits it. */
  readonly track: <T>(promise: Promise<T>) => Promise<T>
  /** Awaits every captured promise (and any they cause) inside `act`. */
  readonly settle: () => Promise<void>
  /** Steps frames inside `act` until the clock stops. */
  readonly play: (stepMs?: number, maxFrames?: number) => Promise<number>
}

/** TimelineClock caps one frame at 64ms, so larger steps gain nothing. */
const clockStepMs = 64

export function createTestRuntime(): TestRuntime {
  const frames = new ManualFrames()
  const captured: Array<Promise<unknown>> = []
  const track = <T,>(promise: Promise<T>): Promise<T> => {
    captured.push(promise)

    return promise
  }

  const warnings: string[] = []
  const runtime: ExplorerRuntime = {
    frames,
    layout: (graph, options) => track(layoutGraph(graph, options)),
    warn: (message) => warnings.push(message),
  }
  const settle = async (): Promise<void> => {
    await act(async () => {
      // Awaiting may capture more (layout after a machine loads), so drain until stable.
      while (captured.length > 0) await Promise.all(captured.splice(0))
    })
  }

  return {
    frames,
    runtime,
    warnings,
    provide: (element) => (
      <ExplorerRuntimeContext.Provider value={runtime}>
        {element}
      </ExplorerRuntimeContext.Provider>
    ),
    track,
    settle,
    play: async (stepMs = clockStepMs, maxFrames = 2_000) => {
      let count = 0

      await act(async () => {
        count = frames.runUntilIdle(stepMs, maxFrames)
      })

      return count
    },
  }
}

/** A source whose loads resolve immediately and are captured by `runtime`. */
export function trackedSource(
  runtime: TestRuntime,
  catalog: ExplorerCatalog,
  machine: ExplorerMachine | Promise<ExplorerMachine>,
  overrides: Partial<ExplorerSource> = {},
): ExplorerSource {
  return {
    mode: "embedded",
    loadSession: () =>
      runtime.track(
        Promise.resolve({
          version: "0.1.0",
          root: "./src",
          watching: false,
        }),
      ),
    loadCatalog: () => runtime.track(Promise.resolve(catalog)),
    loadMachine: () => runtime.track(Promise.resolve(machine)),
    ...overrides,
  }
}

/** A promise the test resolves explicitly. */
export function deferred<T>(): {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
} {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })

  return { promise, resolve }
}
