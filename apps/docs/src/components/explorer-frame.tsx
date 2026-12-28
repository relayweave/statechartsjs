import { ExternalLink } from "lucide-react"

interface ExplorerFrameProps {
  /** Catalogue key of a documentation machine, such as `note`. */
  machine: string
  /** Scenario id to select, as shown in the explorer URL. */
  scenario?: string
  height?: number
}

/**
 * Embeds the explorer page for one machine. The frame keeps the explorer's
 * full-viewport layout and URL state out of the docs page.
 */
export function ExplorerFrame({
  machine,
  scenario,
  height = 620,
}: ExplorerFrameProps) {
  const query = new URLSearchParams({ machine })

  if (scenario) query.set("scenario", scenario)
  const href = `/explorer?${query}`

  return (
    <div className="not-prose my-6 overflow-hidden rounded-xl border bg-fd-card">
      <div className="flex items-center justify-between border-b px-4 py-2 text-xs text-fd-muted-foreground">
        <span className="flex items-center gap-2">
          <span className="size-2 rounded-full bg-rw-accent" />
          Explorer: the real renderer over this machine
        </span>
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-1 rounded-md px-2 py-1 hover:bg-fd-accent hover:text-fd-accent-foreground"
        >
          Open full screen
          <ExternalLink className="size-3.5" />
        </a>
      </div>
      <iframe
        title={`Explorer: ${machine}`}
        src={href}
        loading="lazy"
        className="block w-full border-0"
        style={{ height }}
      />
    </div>
  )
}
