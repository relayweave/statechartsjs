import { expect, it } from "vitest"
import { TimelineClock, type FrameScheduler } from "../src/motion/clock.js"
import { frameAt, type FrameOptions } from "../src/motion/frame.js"
import {
  arrivalStops,
  buildSequentialTimeline,
  buildTimeline,
  type MotionOp,
  type TimelineOptions,
} from "../src/motion/timeline.js"

const options: TimelineOptions = {
  speed: 0.2,
  minMoveMs: 220,
  maxMoveMs: 1600,
  finals: new Set(["done"]),
  resting: new Set(["a", "b", "c", "r1", "r2", "done"]),
  tailMs: 1200,
}
const frameOptions: FrameOptions = {
  parents: new Map([
    ["a", "root"],
    ["b", "root"],
    ["c", "root"],
    ["done", "root"],
    ["r1", "root"],
    ["r2", "root"],
    ["root", undefined],
  ]),
  finalTones: new Map([["done", "success"]]),
  keepTrail: true,
  bursts: true,
  reduced: false,
}
const line = (length: number) => [
  { x: 0, y: 0 },
  { x: length, y: 0 },
]
const move = (
  to: string,
  length: number,
  extra: Partial<Extract<MotionOp, { move: string }>> = {},
): MotionOp => ({
  move: `to-${to}`,
  to,
  points: line(length),
  label: `GO_${to.toUpperCase()}`,
  detail: `→ ${to}`,
  ...extra,
})

const at = (timeline: ReturnType<typeof buildTimeline>, timeMs: number) =>
  [...frameAt(timeline, timeMs, frameOptions).active].toSorted()

it("keeps a state active from its arrival until a move leaves it and totals the run", () => {
  const timeline = buildTimeline(
    [
      move("a", 40, { pseudo: true }),
      { dwell: "a", ms: 100, kind: "idle" },
      move("b", 100, { exits: ["a"] }),
      { dwell: "b", ms: 300, kind: "service", caption: "invoking · save" },
      move("done", 200, { exits: ["b"] }),
    ],
    options,
  )

  expect(timeline.moves.map(({ t0, t1 }) => [t0, t1])).toEqual([
    [0, 220],
    [320, 820],
    [1120, 2120],
  ])
  expect(timeline.stays).toEqual([
    { node: "a", t0: 220, t1: 320, tag: 0 },
    { node: "b", t0: 820, t1: 1120, tag: 0 },
    { node: "done", t0: 2120, t1: Infinity, tag: 0 },
  ])
  expect(timeline.endMs).toBe(2120)
  expect(timeline.totalMs).toBe(3320)
  expect(arrivalStops(timeline, options.resting)).toEqual([220, 820, 2120])
  expect(arrivalStops(timeline, new Set(["b"]))).toEqual([820])
  expect(at(timeline, 100)).toEqual([])
  expect(at(timeline, 900)).toEqual(["b", "root"])
  expect(at(timeline, 5000)).toEqual(["done", "root"])
})

it("starts joined branches together, waits for the slowest and keeps both regions active", () => {
  const timeline = buildTimeline(
    [
      {
        fork: [[move("r1", 50)], [move("r2", 200)]],
        join: "root",
      },
      move("c", 100, { exits: ["r1"] }),
    ],
    options,
  )

  expect(timeline.moves.map(({ to, t0, t1 }) => [to, t0, t1])).toEqual([
    ["r1", 0, 250],
    ["r2", 0, 1000],
    ["c", 1000, 1500],
  ])
  expect(at(timeline, 600)).toEqual(["r1", "root"])
  expect(at(timeline, 1200)).toEqual(["r2", "root"])
  expect(at(timeline, 1600)).toEqual(["c", "r2", "root"])
  expect(frameAt(timeline, 700, frameOptions).tokens).toHaveLength(1)
})

it("ends independent branches: finals stay lit, a stopped loop fades", () => {
  const timeline = buildTimeline(
    [
      move("a", 40, { pseudo: true }),
      {
        fork: [
          [move("done", 100, { exits: ["a"] }), { end: "done", via: "GO" }],
          [move("b", 50, { exits: ["a"], loop: true })],
        ],
      },
    ],
    options,
  )

  expect(timeline.loops).toEqual([{ node: "b", t: 470, label: "→ b", tag: 0 }])
  expect(timeline.endings).toEqual([
    { node: "done", t: 720, via: "GO", tag: 0 },
  ])
  expect(timeline.stays).toContainEqual({
    node: "done",
    t0: 720,
    t1: Infinity,
    tag: 0,
  })
  expect(timeline.stays).toContainEqual({
    node: "b",
    t0: 470,
    t1: 1370,
    tag: 0,
  })
  expect(timeline.endMs).toBe(720)
  expect(at(timeline, 1000)).toEqual(["b", "done", "root"])
  expect(at(timeline, 2000)).toEqual(["done", "root"])
})

it("plays sequences in turn with a gap and fades earlier trails", () => {
  const sequence = [
    move("a", 40, { pseudo: true }),
    move("b", 100, { exits: ["a"] }),
  ]
  const timeline = buildSequentialTimeline([sequence, sequence], {
    ...options,
    gapMs: 1000,
  })

  expect(timeline.spans).toEqual([
    { tag: 0, t0: 0, t1: 720 },
    { tag: 1, t0: 1720, t1: 2440 },
  ])
  expect(timeline.stays).toContainEqual({
    node: "b",
    t0: 720,
    t1: 1720,
    tag: 0,
  })
  expect(timeline.stays).toContainEqual({
    node: "b",
    t0: 2440,
    t1: Infinity,
    tag: 1,
  })

  const frame = frameAt(timeline, 2000, frameOptions)

  expect(frame.currentTag).toBe(1)
  expect(frame.trails.filter((trail) => trail.faded)).toHaveLength(2)
  expect(
    frame.trails.filter((trail) => !trail.faded).map((trail) => trail.live),
  ).toEqual([false, true])
})

it("derives the same frame for the same time", () => {
  const timeline = buildTimeline(
    [
      move("a", 40, { pseudo: true }),
      {
        dwell: "a",
        ms: 600,
        kind: "timer",
        label: "2s",
        caption: "waiting · after 2000ms",
      },
      move("b", 100, { exits: ["a"], disruption: true }),
      move("done", 100, { exits: ["b"] }),
    ],
    options,
  )
  const project = (timeMs: number) => {
    const frame = frameAt(timeline, timeMs, frameOptions)

    return {
      active: [...frame.active].toSorted(),
      hot: [...frame.hotEdges],
      tokens: frame.tokens.map(({ at: point, tail, disruption }) => ({
        at: point,
        tail: tail.length,
        disruption,
      })),
      trails: frame.trails.map(({ points, live, arrow }) => ({
        end: points.at(-1),
        live,
        arrow,
      })),
      transforms: Object.fromEntries(
        [...frame.transforms].map(([node, { scale, dx }]) => [
          node,
          { scale: Number(scale.toFixed(3)), dx: Number(dx.toFixed(2)) },
        ]),
      ),
      rings: frame.rings.map(({ node, tone, grow, opacity }) => ({
        node,
        tone,
        grow: Number(grow.toFixed(1)),
        opacity: Number(opacity.toFixed(2)),
      })),
      bursts: frame.bursts.length,
      dwells: frame.dwells.map(({ kind, progress, label }) => ({
        kind,
        progress: Number(progress.toFixed(2)),
        label,
      })),
      caption: frame.caption,
    }
  }

  expect(project(500)).toEqual(project(500))
  expect(project(500)).toMatchSnapshot("timer dwell")
  expect(project(1270)).toMatchSnapshot("disruption edge in flight")
  expect(project(1360)).toMatchSnapshot("disruption arrival shakes")
  expect(project(1950)).toMatchSnapshot("final arrival rings")
  expect(
    frameAt(timeline, 1270, { ...frameOptions, reduced: true }).tokens,
  ).toEqual([])
})

function frames(): FrameScheduler & { advance(now: number): void } {
  let callbacks: ((now: number) => void)[] = []

  return {
    request(callback) {
      callbacks.push(callback)
    },
    advance(now) {
      const pending = callbacks

      callbacks = []
      pending.forEach((callback) => callback(now))
    },
  }
}

it("advances one clock by clamped frame steps at the chosen speed and stops at the end", () => {
  const scheduler = frames()
  const clock = new TimelineClock(scheduler)

  clock.load(1000, [200, 600])
  clock.play()
  scheduler.advance(0)
  scheduler.advance(16)
  expect(clock.getState().timeMs).toBe(16)
  scheduler.advance(1016)
  expect(clock.getState().timeMs).toBe(80)
  clock.cycleSpeed()
  expect(clock.getState().speed).toBe(2)
  scheduler.advance(1032)
  expect(clock.getState().timeMs).toBe(112)
  clock.seek(990)
  scheduler.advance(1048)
  expect(clock.getState()).toEqual({ timeMs: 1000, playing: false, speed: 2 })
  clock.play()
  expect(clock.getState()).toMatchObject({ timeMs: 0, playing: true })
  clock.step(1)
  expect(clock.getState()).toMatchObject({ timeMs: 200, playing: false })
  clock.step(1)
  clock.step(-1)
  expect(clock.getState().timeMs).toBe(200)
})

it("jumps between arrivals under reduced motion", () => {
  const scheduler = frames()
  const clock = new TimelineClock(scheduler)

  clock.setReduced(true)
  clock.load(2000, [300, 900])
  clock.play()
  scheduler.advance(0)

  for (let now = 16; now < 900; now += 16) scheduler.advance(now)
  expect(clock.getState().timeMs).toBe(0)
  scheduler.advance(912)
  expect(clock.getState().timeMs).toBe(300)
})
