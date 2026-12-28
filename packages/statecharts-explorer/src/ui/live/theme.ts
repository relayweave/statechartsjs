/** Colors SVG presentation attributes need as literals; CSS handles every other surface. */
export type LiveTheme = "dark" | "light"

export interface LivePalette {
  readonly edge: string
  readonly highlighted: string
  readonly rejected: string
  readonly selected: string
}

export const palettes: Readonly<Record<LiveTheme, LivePalette>> = {
  dark: {
    edge: "#8595a5",
    highlighted: "#e8bd67",
    rejected: "#db7d7d",
    selected: "#81cbb0",
  },
  light: {
    edge: "#64748b",
    highlighted: "#c2410c",
    rejected: "#dc2626",
    selected: "#0d9488",
  },
}
