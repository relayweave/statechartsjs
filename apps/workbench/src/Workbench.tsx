import { Explorer } from "@relayweave/statecharts-explorer/ui"
import { lazy, Suspense, useMemo, useSyncExternalStore } from "react"
import { createWorkbenchExplorerSource } from "./explorer-source.js"

const LiveSession = lazy(() => import("./App.js"))
const liveHash = "#/live"

function subscribe(listener: () => void): () => void {
  window.addEventListener("hashchange", listener)

  return () => window.removeEventListener("hashchange", listener)
}

const isLive = () => window.location.hash === liveHash

/** Explorer is the default review screen; live tooling stays one explicit route away. */
export function Workbench({ version }: { readonly version: string }) {
  const live = useSyncExternalStore(subscribe, isLive, () => false)
  const source = useMemo(
    () => createWorkbenchExplorerSource(version),
    [version],
  )

  return live ? (
    <Suspense fallback={<p role="status">Loading live session…</p>}>
      <LiveSession />
    </Suspense>
  ) : (
    <Explorer source={source} />
  )
}
