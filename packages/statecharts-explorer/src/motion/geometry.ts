/** Polyline geometry for tokens and trails, in flow (graph) coordinates. */
export interface XY {
  readonly x: number
  readonly y: number
}

export interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

function segmentLength(from: XY, to: XY): number {
  return Math.hypot(to.x - from.x, to.y - from.y)
}

export function pathLength(points: readonly XY[]): number {
  let total = 0

  for (let index = 1; index < points.length; index += 1)
    total += segmentLength(points[index - 1]!, points[index]!)

  return total
}

/** Point at `fraction` (clamped to 0–1) of the polyline's length. */
export function pointAt(points: readonly XY[], fraction: number): XY {
  const first = points[0]

  if (!first) return { x: 0, y: 0 }
  let remaining = Math.min(1, Math.max(0, fraction)) * pathLength(points)

  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1]!
    const to = points[index]!
    const length = segmentLength(from, to)

    if (remaining <= length || index === points.length - 1) {
      const ratio = length === 0 ? 0 : Math.min(1, remaining / length)

      return {
        x: from.x + (to.x - from.x) * ratio,
        y: from.y + (to.y - from.y) * ratio,
      }
    }

    remaining -= length
  }

  return first
}

/** The drawn-so-far prefix of the polyline at `fraction`. */
export function partialPath(points: readonly XY[], fraction: number): XY[] {
  const first = points[0]

  if (!first) return []
  const clamped = Math.min(1, Math.max(0, fraction))

  if (clamped >= 1) return [...points]
  let remaining = clamped * pathLength(points)
  const out: XY[] = [first]

  for (let index = 1; index < points.length && remaining > 0; index += 1) {
    const from = points[index - 1]!
    const to = points[index]!
    const length = segmentLength(from, to)

    if (remaining >= length) {
      out.push(to)
      remaining -= length
      continue
    }

    const ratio = length === 0 ? 0 : remaining / length

    out.push({
      x: from.x + (to.x - from.x) * ratio,
      y: from.y + (to.y - from.y) * ratio,
    })
    break
  }

  return out
}

export function svgPath(points: readonly XY[]): string {
  return points
    .map((point, index) => `${index ? "L" : "M"}${point.x},${point.y}`)
    .join(" ")
}

/** Orthogonal route between two boxes for transitions the layout does not draw. */
export function connect(from: Box, to: Box): XY[] {
  const fromCenterX = from.x + from.width / 2
  const toCenterX = to.x + to.width / 2
  const rightward = toCenterX >= fromCenterX
  const start = {
    x: rightward ? from.x + from.width : from.x,
    y: from.y + from.height / 2,
  }
  const end = {
    x: rightward ? to.x : to.x + to.width,
    y: to.y + to.height / 2,
  }

  return elbow(start, end)
}

/** Orthogonal route between two points: across, down, across. */
export function elbow(from: XY, to: XY): XY[] {
  if (Math.abs(from.y - to.y) < 0.5) return [from, to]
  const middle = (from.x + to.x) / 2

  return [from, { x: middle, y: from.y }, { x: middle, y: to.y }, to]
}

export function leftCenter(box: Box): XY {
  return { x: box.x, y: box.y + box.height / 2 }
}
