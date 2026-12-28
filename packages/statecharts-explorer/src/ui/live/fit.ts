export interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface Size {
  readonly width: number
  readonly height: number
}

export interface FitOptions {
  /** Space kept around the graph, in pixels. */
  readonly padding: number
  /** The fit never zooms below this, so labels stay readable; the graph is panned instead. */
  readonly minZoom: number
  readonly maxZoom: number
}

/** The zoom that fits `bounds` into `size` across, bounded by the options. */
export function fitZoom(
  bounds: Box,
  width: number,
  { padding, minZoom, maxZoom }: FitOptions,
): number {
  return Math.min(
    maxZoom,
    Math.max(minZoom, (width - 2 * padding) / bounds.width),
  )
}

/**
 * A viewport that shows `bounds` as large as the options allow. A graph that fits is
 * centered; one held back by `minZoom` starts at its top-left corner and is panned.
 */
export function fitViewport(
  bounds: Box,
  size: Size,
  options: FitOptions,
): { readonly x: number; readonly y: number; readonly zoom: number } {
  const { padding, minZoom, maxZoom } = options
  const zoom = Math.min(
    maxZoom,
    Math.max(
      minZoom,
      Math.min(
        (size.width - 2 * padding) / bounds.width,
        (size.height - 2 * padding) / bounds.height,
      ),
    ),
  )
  const place = (extent: number, origin: number, available: number) =>
    extent * zoom <= available - 2 * padding
      ? (available - extent * zoom) / 2 - origin * zoom
      : padding - origin * zoom

  return {
    x: place(bounds.width, bounds.x, size.width),
    y: place(bounds.height, bounds.y, size.height),
    zoom,
  }
}

export interface Viewport {
  readonly x: number
  readonly y: number
  readonly zoom: number
}

/**
 * Where to center the view so every box in `boxes` is on screen, or `null` when they already
 * are, with `margin` pixels to spare. A group larger than the screen is centered rather than
 * revealed in full.
 */
export function revealCenter(
  boxes: readonly Box[],
  viewport: Viewport,
  size: Size,
  margin: number,
): { readonly x: number; readonly y: number } | null {
  if (boxes.length === 0) return null
  const left = Math.min(...boxes.map((box) => box.x))
  const top = Math.min(...boxes.map((box) => box.y))
  const right = Math.max(...boxes.map((box) => box.x + box.width))
  const bottom = Math.max(...boxes.map((box) => box.y + box.height))
  const visible =
    left * viewport.zoom + viewport.x >= margin &&
    top * viewport.zoom + viewport.y >= margin &&
    right * viewport.zoom + viewport.x <= size.width - margin &&
    bottom * viewport.zoom + viewport.y <= size.height - margin

  return visible ? null : { x: (left + right) / 2, y: (top + bottom) / 2 }
}
