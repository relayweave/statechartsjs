import { vi } from "vitest"

/**
 * A ResizeObserver that reports every observed element once, synchronously, on `observe`.
 * The polyfill schedules its reports on animation frames and timers, which tests cannot step.
 */
export class ImmediateResizeObserver implements ResizeObserver {
  readonly #callback: ResizeObserverCallback

  constructor(callback: ResizeObserverCallback) {
    this.#callback = callback
  }

  observe(target: Element): void {
    const rect = target.getBoundingClientRect()
    const size = { inlineSize: rect.width, blockSize: rect.height }

    this.#callback(
      [
        {
          target,
          contentRect: rect,
          borderBoxSize: [size],
          contentBoxSize: [size],
          devicePixelContentBoxSize: [size],
        },
      ],
      this,
    )
  }

  unobserve(): void {}

  disconnect(): void {}
}

/** A ResizeObserver that never reports; for tests that do not depend on measured sizes. */
export class InertResizeObserver implements ResizeObserver {
  observe(): void {}

  unobserve(): void {}

  disconnect(): void {}
}

function translationOf(element: HTMLElement): { x: number; y: number } {
  const match = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(
    element.style.transform,
  )

  if (!match) return { x: 0, y: 0 }

  return { x: Number(match[1]), y: Number(match[2]) }
}

/** Parses the `scale`, `translate` and `matrix` transforms React Flow writes. */
class LayoutDOMMatrixReadOnly {
  readonly m11: number
  readonly m12: number
  readonly m21: number
  readonly m22: number
  readonly m41: number
  readonly m42: number

  constructor(transform: string) {
    const scale = /scale\(([^)]+)\)/.exec(transform)?.[1]?.split(",")
    const translate = /translate\(([^)]+)\)/.exec(transform)?.[1]?.split(",")
    const matrix = /matrix\(([^)]+)\)/.exec(transform)?.[1]?.split(",")

    if (matrix) {
      this.m11 = Number(matrix[0])
      this.m12 = Number(matrix[1])
      this.m21 = Number(matrix[2])
      this.m22 = Number(matrix[3])
      this.m41 = Number(matrix[4])
      this.m42 = Number(matrix[5])

      return
    }

    this.m11 = scale ? Number.parseFloat(scale[0] ?? "1") : 1
    this.m12 = 0
    this.m21 = 0
    this.m22 = scale ? Number.parseFloat(scale[1] ?? scale[0] ?? "1") : 1
    this.m41 = translate ? Number.parseFloat(translate[0] ?? "0") : 0
    this.m42 = translate ? Number.parseFloat(translate[1] ?? "0") : 0
  }
}

const flowSize = (element: HTMLElement, axis: "width" | "height"): number => {
  if (element.classList.contains("react-flow__handle")) return 1

  const fallback = element.classList.contains("react-flow__node")
    ? { width: 160, height: 76 }
    : { width: 1200, height: 800 }

  return Number.parseFloat(element.style[axis]) || fallback[axis]
}

/**
 * Gives jsdom the deterministic layout React Flow measures: nodes and handles
 * report the size and position React Flow assigned them, containers a fixed
 * viewport, and resize observations arrive synchronously. Undo with
 * `vi.unstubAllGlobals()` and `vi.restoreAllMocks()`.
 */
export function installFlowLayout(): void {
  vi.stubGlobal("DOMMatrixReadOnly", LayoutDOMMatrixReadOnly)
  vi.stubGlobal("ResizeObserver", ImmediateResizeObserver)
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement): DOMRect {
      const node = this.classList.contains("react-flow__node")
        ? this
        : this.classList.contains("react-flow__handle")
          ? this.closest<HTMLElement>(".react-flow__node")
          : null
      const origin = node ? translationOf(node) : { x: 0, y: 0 }
      const handle = node !== null && node !== this
      const left =
        origin.x + (handle ? Number.parseFloat(this.style.left) || 0 : 0)
      const top =
        origin.y + (handle ? Number.parseFloat(this.style.top) || 0 : 0)
      const width = flowSize(this, "width")
      const height = flowSize(this, "height")

      return {
        x: left,
        y: top,
        left,
        top,
        right: left + width,
        bottom: top + height,
        width,
        height,
        toJSON: () => ({}),
      }
    },
  )
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return flowSize(this, "width")
    },
  )
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return flowSize(this, "height")
    },
  )
}
