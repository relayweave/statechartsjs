import {
  assign,
  createActor,
  event,
  setup,
  type Clock,
} from "@relayweave/statecharts"

//#region retry
export const retryMachine = setup<{ context: { attempt: number } }>()({
  events: { FAIL: event(), SUCCEED: event() },
  delays: {
    backoff: ({ context }) => 100 * 2 ** context.attempt,
    attemptTimeout: 5000,
  },
}).createMachine({
  id: "retry",
  context: { attempt: 0 },
  initial: "waiting",
  states: {
    waiting: { after: { backoff: "trying" } },
    trying: {
      entry: assign(({ context }) => ({ attempt: context.attempt + 1 })),
      after: { attemptTimeout: "timedOut" },
      on: { FAIL: "waiting", SUCCEED: "done" },
    },
    done: { type: "final" },
    timedOut: { type: "final" },
  },
})
//#endregion retry

//#region panel
export const panelMachine = setup<{
  context: { closedBy: "timeout" | "user" | null }
}>()({
  events: {
    SELECT: event(),
    BACK: event(),
    REOPEN: event(),
    CLOSE: event(),
  },
}).createMachine({
  id: "panel",
  context: { closedBy: null },
  initial: "open",
  states: {
    open: {
      initial: "list",
      after: {
        30_000: {
          target: "closed",
          actions: assign({ closedBy: "timeout" }),
        },
      },
      on: {
        REOPEN: { target: "open", reenter: true },
        CLOSE: { target: "closed", actions: assign({ closedBy: "user" }) },
      },
      states: {
        list: { on: { SELECT: "detail" } },
        detail: { on: { BACK: "list" } },
      },
    },
    closed: { type: "final" },
  },
})
//#endregion panel

//#region clock
export class ManualClock implements Clock {
  private time = 0
  private nextId = 0
  private readonly jobs = new Map<number, { at: number; run: () => void }>()

  now(): number {
    return this.time
  }

  setTimeout(run: () => void, delay: number): number {
    const id = ++this.nextId

    this.jobs.set(id, { at: this.time + delay, run })

    return id
  }

  clearTimeout(id: unknown): void {
    if (typeof id === "number") this.jobs.delete(id)
  }

  /** Timers the actor has started and not yet fired or cancelled. */
  get pending(): number {
    return this.jobs.size
  }

  /** Moves time forward, running each due timer in deadline order. */
  advance(milliseconds: number): void {
    const end = this.time + milliseconds

    for (;;) {
      const due = [...this.jobs]
        .filter(([, job]) => job.at <= end)
        .toSorted(([a, left], [b, right]) => left.at - right.at || a - b)[0]

      if (!due) break
      const [id, job] = due

      this.time = job.at
      this.jobs.delete(id)
      job.run()
    }

    this.time = end
  }
}
//#endregion clock

//#region usage
export function runRetry(): string[] {
  const clock = new ManualClock()
  const actor = createActor(retryMachine, { clock }).start()
  const seen: string[] = []
  const note = () => seen.push(String(actor.getSnapshot().value))

  clock.advance(99)
  note() // "waiting": the first backoff is 100 ms
  clock.advance(1)
  note() // "trying"
  actor.send({ type: "FAIL" })
  clock.advance(199)
  note() // "waiting": the second backoff is 200 ms
  clock.advance(1)
  note() // "trying"
  clock.advance(5000)
  note() // "timedOut"

  return seen
}
//#endregion usage
