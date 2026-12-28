//#region machine
import {
  assign,
  event,
  fromPromise,
  payload,
  setup,
} from "@relayweave/statecharts"

export type UploadResult = { url: string }

export const uploader = setup<{
  context: { name: string; url: string | null }
}>()({
  events: { PICK: payload<{ name: string }>(), CANCEL: event() },
  actors: {
    upload: fromPromise<UploadResult, { name: string }>(
      async ({ input, signal }) => {
        const response = await fetch(`/uploads/${input.name}`, {
          method: "POST",
          signal,
        })

        return (await response.json()) as UploadResult
      },
    ),
  },
})
  .extend({
    actions: {
      track: ({ context }) => {
        navigator.sendBeacon("/analytics", `upload:${context.name}`)
      },
    },
    guards: {
      hasName: ({ event: pick }) => pick.type === "PICK" && pick.name !== "",
    },
  })
  .createMachine({
    context: { name: "", url: null },
    initial: "idle",
    states: {
      idle: {
        on: {
          PICK: {
            guard: "hasName",
            target: "uploading",
            actions: assign(({ event: pick }) => ({ name: pick.name })),
          },
        },
      },
      uploading: {
        entry: "track",
        invoke: {
          src: "upload",
          input: ({ context }) => ({ name: context.name }),
          onDone: {
            target: "done",
            actions: assign(({ event: done }) => ({ url: done.output.url })),
          },
        },
        after: { 5000: "timedOut" },
        on: { CANCEL: "idle" },
      },
      done: { type: "final" },
      timedOut: {},
    },
  })
//#endregion machine

//#region clock
import type { Clock } from "@relayweave/statecharts"

/** A clock that only moves when the test says so. */
export class ManualClock implements Clock {
  private time = 0
  private nextId = 0
  private readonly timers = new Map<
    number,
    { readonly at: number; readonly callback: () => void }
  >()

  now(): number {
    return this.time
  }

  setTimeout(callback: () => void, delay: number): number {
    const id = ++this.nextId

    this.timers.set(id, { at: this.time + delay, callback })

    return id
  }

  clearTimeout(id: unknown): void {
    this.timers.delete(id as number)
  }

  /** Runs every timer that falls due within `ms`, earliest first. */
  advance(ms: number): void {
    const target = this.time + ms

    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .toSorted(([, a], [, b]) => a.at - b.at)[0]

      if (!due) break
      this.timers.delete(due[0])
      this.time = due[1].at
      due[1].callback()
    }

    this.time = target
  }

  get pending(): number {
    return this.timers.size
  }
}
//#endregion clock
