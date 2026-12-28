/**
 * Setup mistakes that leave the live canvas blank without any error: the
 * stylesheet was not imported, or the graph's container has no height.
 */
export function canvasProblem(root: HTMLElement): string | null {
  if (getComputedStyle(root).getPropertyValue("--rw-bg").trim() === "")
    return "The live canvas is unstyled because its stylesheet is missing. Import it once in your app: import '@relayweave/statecharts-explorer/ui/live.css'."

  const flow = root.querySelector(".react-flow")

  if (flow && flow.getBoundingClientRect().height === 0)
    return "The live canvas drew an empty graph because its container has no height. A percentage `height` needs a parent with a definite height; size the parent, or pass a pixel height such as height={420}."

  return null
}
