import { createFileRoute } from "@tanstack/react-router"
import { lazy, Suspense, useSyncExternalStore } from "react"

export const Route = createFileRoute("/explorer")({
  component: ExplorerPage,
  head: () => ({
    meta: [
      { title: "Explorer | Relayweave Statecharts" },
      {
        name: "description",
        content:
          "The statechart explorer running in your browser over the documentation's machines and recorded scenarios.",
      },
    ],
  }),
})

// React Flow, ELK and the explorer styles load only on this route.
const DocsExplorer = lazy(() => import("@/components/docs-explorer"))

const noopSubscribe = () => () => {}

function ExplorerPage() {
  // The explorer reads and writes the URL and measures the DOM, so it renders in the browser only.
  const isClient = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  )

  return isClient ? (
    <Suspense fallback={null}>
      <DocsExplorer />
    </Suspense>
  ) : null
}
