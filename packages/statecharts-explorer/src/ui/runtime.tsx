import { createContext, useContext } from "react"
import type { FrameScheduler } from "../motion/clock.js"
import { layoutGraph } from "./graph-layout.js"

/**
 * The asynchronous boundaries `Explorer` owns. Hosts and tests may provide a different value to
 * step animation frames and await layouts explicitly; the default is what production uses.
 */
export interface ExplorerRuntime {
  readonly frames: FrameScheduler | undefined
  readonly layout: typeof layoutGraph
  /** Receives development warnings about setup mistakes, such as a missing stylesheet. Default: `console.warn`. */
  readonly warn?: (message: string) => void
}

export const defaultRuntime: ExplorerRuntime = {
  frames: undefined,
  layout: layoutGraph,
}

export const ExplorerRuntimeContext = createContext(defaultRuntime)

export const useExplorerRuntime = (): ExplorerRuntime =>
  useContext(ExplorerRuntimeContext)
