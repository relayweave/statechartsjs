/**
 * Stands in for `live.css`, which jsdom tests do not load, so the canvas's
 * development check for a missing stylesheet sees what a real app provides.
 */
export function installLiveStyles(): void {
  const style = document.createElement("style")

  style.dataset.testStyles = "live"
  style.textContent = ".rw-canvas, .rw-inspector { --rw-bg: #111820; }"
  document.head.append(style)
}

export function removeLiveStyles(): void {
  document.head.querySelector("style[data-test-styles='live']")?.remove()
}
