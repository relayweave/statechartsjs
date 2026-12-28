import { use, useId } from "react"
import { useIsClient, useSiteTheme } from "@/components/theme"

/**
 * Client-only Mermaid renderer. Mermaid loads lazily in the browser; the server
 * and the hydration pass render nothing. The theme follows the `dark` class.
 */
export function Mermaid({ chart }: { chart: string }) {
  if (!useIsClient()) return null

  return <MermaidContent chart={chart} />
}

const cache = new Map<string, Promise<unknown>>()

function cached<T>(key: string, create: () => Promise<T>): Promise<T> {
  const existing = cache.get(key)

  if (existing) return existing as Promise<T>
  const promise = create()

  cache.set(key, promise)

  return promise
}

/** Site palette for Mermaid's `base` theme: neutral surfaces, teal accents. */
const palettes = {
  light: {
    darkMode: false,
    background: "#ffffff",
    primaryColor: "#f0fdfa",
    primaryBorderColor: "#0d9488",
    primaryTextColor: "#134e4a",
    secondaryColor: "#ccfbf1",
    secondaryBorderColor: "#14b8a6",
    tertiaryColor: "#f8fafc",
    tertiaryBorderColor: "#99f6e4",
    lineColor: "#64748b",
    textColor: "#0f172a",
    edgeLabelBackground: "#ffffff",
    noteBkgColor: "#f0fdfa",
    noteBorderColor: "#5eead4",
  },
  dark: {
    darkMode: true,
    background: "#0a0a0a",
    primaryColor: "#042f2e",
    primaryBorderColor: "#2dd4bf",
    primaryTextColor: "#ccfbf1",
    secondaryColor: "#134e4a",
    secondaryBorderColor: "#14b8a6",
    tertiaryColor: "#111827",
    tertiaryBorderColor: "#115e59",
    lineColor: "#94a3b8",
    textColor: "#e2e8f0",
    edgeLabelBackground: "#0a0a0a",
    noteBkgColor: "#042f2e",
    noteBorderColor: "#0f766e",
  },
} as const

function MermaidContent({ chart }: { chart: string }) {
  const id = useId().replaceAll(":", "")
  const theme = useSiteTheme()
  const { default: mermaid } = use(cached("mermaid", () => import("mermaid")))

  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    fontFamily: "inherit",
    theme: "base",
    themeVariables: palettes[theme],
  })

  const { svg } = use(
    cached(`${theme}\n${chart}`, () =>
      mermaid.render(`mermaid-${id}`, chart.replaceAll("\\n", "\n")),
    ),
  )

  return (
    <div
      className="my-6 flex justify-center overflow-x-auto [&_svg]:max-w-full"
      // Mermaid renders this SVG from chart source authored in this repository.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}
