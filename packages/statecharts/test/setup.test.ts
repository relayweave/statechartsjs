import { expect, it } from "vitest"
import {
  assign,
  createActor,
  fromCallback,
  setup,
  type Clock,
} from "../src/index.js"

class ManualClock implements Clock {
  time = 0
  next = 0
  readonly jobs = new Map<number, { at: number; run: () => void }>()
  setTimeout(run: () => void, delay: number): unknown {
    const id = ++this.next

    this.jobs.set(id, { at: this.time + delay, run })

    return id
  }
  clearTimeout(id: unknown): void {
    if (typeof id === "number") this.jobs.delete(id)
  }
  advance(ms: number): void {
    const end = this.time + ms

    for (;;) {
      const due = [...this.jobs.entries()]
        .filter(([, job]) => job.at <= end)
        .toSorted((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]

      if (!due) break
      this.time = due[1].at
      this.jobs.delete(due[0])
      due[1].run()
    }

    this.time = end
  }
}

it("extends implementations immutably while retaining services, guards and state-owned delays", () => {
  const clock = new ManualClock()
  const observed: number[] = []
  const started: number[] = []
  const stopped: number[] = []
  const base = setup<{
    context: { count: number }
    events: { type: "ADD"; amount: number } | { type: "GO" }
  }>()({
    actors: {
      watch: fromCallback<never, { count: number }>(({ input }) => {
        started.push(input.count)

        return () => {
          stopped.push(input.count)
        }
      }),
    },
  }).extend({
    actions: {
      seed: assign(({ context }) => ({ count: context.count + 1 })),
      record: ({ context }) => {
        observed.push(context.count)
      },
      add: assign(({ context, event }) => ({
        count: context.count + (event.type === "ADD" ? event.amount : 0),
      })),
    },
    guards: { allowed: ({ context }) => context.count > 0 },
    delays: { wait: ({ context }) => context.count * 10 },
  })
  const extended = base
    .extend({
      actions: { seed: assign({ count: ({ context }) => context.count + 10 }) },
    })
    .extend({ guards: { allowed: ({ context }) => context.count >= 12 } })
  const model = (author: typeof base) =>
    author.createMachine({
      context: { count: 0 },
      entry: ["seed", "record"],
      initial: "ready",
      states: {
        ready: {
          on: {
            ADD: { actions: "add" },
            GO: { guard: "allowed", target: "waiting" },
          },
        },
        waiting: {
          invoke: {
            src: "watch",
            input: ({ context }) => ({ count: context.count }),
          },
          after: { wait: "done" },
        },
        done: { type: "final" },
      },
    })
  const original = createActor(model(base), { clock })
  const changed = createActor(model(extended), { clock })

  try {
    original.start()
    changed.start()
    expect(observed).toEqual([1, 10])
    changed.send({ type: "GO" })
    expect(changed.getSnapshot().matches("ready")).toBe(true)
    expect(started).toEqual([])
    original.send({ type: "ADD", amount: 3 })
    original.send({ type: "GO" })
    changed.send({ type: "ADD", amount: 3 })
    changed.send({ type: "GO" })
    expect(started).toEqual([4, 13])
    clock.advance(40)
    expect(original.getSnapshot().status).toBe("done")
    expect(changed.getSnapshot().matches("waiting")).toBe(true)
    expect(stopped).toEqual([4])
    clock.advance(90)
    expect(changed.getSnapshot().status).toBe("done")
    expect(stopped).toEqual([4, 13])
  } finally {
    original.stop()
    changed.stop()
  }
})

it("rejects unsupported extension fields rather than silently replacing actor contracts", () => {
  const author = setup({})

  expect(() =>
    Reflect.apply(author.extend, undefined, [{ actors: {} }]),
  ).toThrow("setup.extend.actors: unsupported implementation field")
})
