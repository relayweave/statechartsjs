import { describe, expect, it } from "vitest"
import { fitViewport, fitZoom, revealCenter } from "../src/ui/live/fit.js"

const options = { padding: 16, minZoom: 0.8, maxZoom: 1 }
const bounds = { x: 0, y: 0, width: 1000, height: 400 }

it("centers a graph that fits and never enlarges it past maxZoom", () => {
  const view = fitViewport(
    { x: 10, y: 20, width: 300, height: 100 },
    { width: 800, height: 400 },
    options,
  )

  expect(view.zoom).toBe(1)
  expect(view).toEqual({ x: 250 - 10, y: 150 - 20, zoom: 1 })
})

it("holds a wide graph at minZoom and starts at its top-left instead of shrinking it", () => {
  const view = fitViewport(bounds, { width: 600, height: 500 }, options)

  expect(view.zoom).toBe(0.8)
  // 1000 * 0.8 does not fit in 600, so the left edge keeps its padding; the height fits and centers.
  expect(view.x).toBe(16)
  expect(view.y).toBe((500 - 400 * 0.8) / 2)
})

it("shrinks to fit above minZoom when the graph allows it", () => {
  const view = fitViewport(bounds, { width: 900, height: 900 }, options)

  expect(view.zoom).toBeCloseTo((900 - 32) / 1000)
  expect(view.zoom).toBeGreaterThan(options.minZoom)
})

it("fitZoom depends on width only, so a canvas can be sized from it", () => {
  expect(fitZoom(bounds, 500, options)).toBe(0.8)
  expect(fitZoom(bounds, 5000, options)).toBe(1)
  expect(fitZoom(bounds, 900, options)).toBeCloseTo(0.868)
})

const box = (x: number, y = 100) => ({ x, y, width: 100, height: 60 })

describe("revealCenter", () => {
  const size = { width: 600, height: 400 }
  const view = { x: 0, y: 0, zoom: 1 }

  it("leaves a view alone while every box is on screen with its margin", () => {
    expect(revealCenter([box(20), box(300)], view, size, 16)).toBeNull()
    expect(revealCenter([], view, size, 16)).toBeNull()
  })

  it("centers on the boxes once one leaves the screen", () => {
    expect(revealCenter([box(800)], view, size, 16)).toEqual({ x: 850, y: 130 })
    expect(revealCenter([box(20), box(800)], view, size, 16)).toEqual({
      x: 460,
      y: 130,
    })
  })

  it("counts the margin and the current pan and zoom", () => {
    expect(revealCenter([box(10)], view, size, 16)).not.toBeNull()
    // Graph x 500 at zoom 0.5 shifted by -300 lands at -50: off screen.
    expect(
      revealCenter([box(500)], { x: -300, y: 0, zoom: 0.5 }, size, 16),
    ).toEqual({ x: 550, y: 130 })
    expect(
      revealCenter([box(500)], { x: -100, y: 0, zoom: 0.5 }, size, 16),
    ).toBeNull()
  })
})
