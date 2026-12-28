/** Orthogonal route with rounded corners, as an SVG path. */
export function roundedOrthogonalPath(
  points: readonly { readonly x: number; readonly y: number }[],
): string {
  if (points.length < 2) return ""
  let path = `M ${points[0]!.x} ${points[0]!.y}`

  for (let index = 1; index < points.length - 1; index += 1) {
    const before = points[index - 1]!
    const corner = points[index]!
    const after = points[index + 1]!
    const incomingLength = Math.hypot(corner.x - before.x, corner.y - before.y)
    const outgoingLength = Math.hypot(after.x - corner.x, after.y - corner.y)
    const incomingHorizontal = before.y === corner.y
    const outgoingHorizontal = corner.y === after.y

    if (incomingHorizontal === outgoingHorizontal) {
      path += ` L ${corner.x} ${corner.y}`
      continue
    }

    const radius = Math.min(8, incomingLength / 2, outgoingLength / 2)
    const entryX = corner.x - ((corner.x - before.x) / incomingLength) * radius
    const entryY = corner.y - ((corner.y - before.y) / incomingLength) * radius
    const exitX = corner.x + ((after.x - corner.x) / outgoingLength) * radius
    const exitY = corner.y + ((after.y - corner.y) / outgoingLength) * radius

    path += ` L ${entryX} ${entryY} Q ${corner.x} ${corner.y} ${exitX} ${exitY}`
  }

  const last = points[points.length - 1]!

  return `${path} L ${last.x} ${last.y}`
}
