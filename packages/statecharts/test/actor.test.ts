import { describe, expect, it } from "vitest"
import {
  assign,
  createActor,
  createMachine,
  fromCallback,
  fromPromise,
  setup,
  type Clock,
} from "../src/index.js"

type SaveInput = { readonly documentId: string }
type SaveOutput = { readonly receipt: string }
type Events = { readonly type: "SAVED" } | { readonly type: "TICK" }

class FakeClock implements Clock {
  private nextId = 0
  private readonly timers = new Map<number, () => void>()

  setTimeout(callback: () => void, _delay: number): unknown {
    const id = ++this.nextId

    this.timers.set(id, callback)

    return id
  }

  clearTimeout(id: unknown): void {
    if (typeof id === "number") this.timers.delete(id)
  }

  fireAll(): void {
    const callbacks = [...this.timers.values()]

    this.timers.clear()

    for (const callback of callbacks) callback()
  }

  get size(): number {
    return this.timers.size
  }
}

describe("actor services and deterministic time", () => {
  it("delivers promise output through a typed onDone event", async () => {
    const save = fromPromise<SaveOutput, SaveInput>(
      async ({ input, signal }) => {
        expect(signal.aborted).toBe(false)

        return { receipt: input.documentId }
      },
    )
    const machine = setup({
      types: {} as {
        context: { receipt?: string }
        events: Events
        input: SaveInput
      },
      actors: { save },
    }).createMachine({
      context: {},
      initial: "saving",
      states: {
        saving: {
          invoke: {
            src: "save",
            input: ({ context }) => ({
              documentId: context.receipt ?? "doc-1",
            }),
            onDone: {
              target: "saved",
              actions: assign(({ event }) => ({
                receipt: event.output.receipt,
              })),
            },
          },
        },
        saved: { type: "final" },
      },
    })
    const actor = createActor(machine, {
      input: { documentId: "doc-1" },
    }).start()
    const { promise: done, resolve: resolveDone } =
      Promise.withResolvers<void>()

    actor.subscribe((snapshot) => {
      if (snapshot.status === "done") resolveDone()
    })
    await done

    expect(actor.getSnapshot().value).toBe("saved")
    expect(actor.getSnapshot().context.receipt).toBe("doc-1")
    expect(actor.getSnapshot().status).toBe("done")
  })

  it("aborts an exited promise scope and ignores its late result", async () => {
    const { promise: pending, resolve: resolveSave } =
      Promise.withResolvers<SaveOutput>()
    let signal: AbortSignal | undefined
    const save = fromPromise<SaveOutput, SaveInput>(
      ({ signal: serviceSignal }) => {
        signal = serviceSignal

        return pending
      },
    )
    const machine = setup({
      types: {} as {
        context: { receipt?: string }
        events: Events
        input: SaveInput
      },
      actors: { save },
    }).createMachine({
      context: {},
      initial: "saving",
      states: {
        saving: {
          invoke: { src: "save", input: { documentId: "doc-2" } },
          on: { TICK: "cancelled" },
        },
        cancelled: { type: "final" },
      },
    })
    const actor = createActor(machine, {
      input: { documentId: "doc-2" },
    }).start()

    expect(signal?.aborted).toBe(false)
    actor.send({ type: "TICK" })
    expect(signal?.aborted).toBe(true)
    resolveSave({ receipt: "late" })
    await pending
    await Promise.resolve()

    expect(actor.getSnapshot().value).toBe("cancelled")
    expect(actor.getSnapshot().context.receipt).toBeUndefined()
  })

  it("disposes a callback that emits synchronously while its state exits", () => {
    const disposed: string[] = []
    const events = fromCallback<Events, void>(({ sendBack }) => {
      sendBack({ type: "SAVED" })

      return () => disposed.push("closed")
    })
    const machine = createMachine({
      initial: "listening",
      states: {
        listening: { invoke: { src: events }, on: { SAVED: "finished" } },
        finished: { type: "final" },
      },
    })
    const actor = createActor(machine).start()

    expect(actor.getSnapshot().value).toBe("finished")
    expect(disposed).toEqual(["closed"])
    actor.stop()
    expect(disposed).toEqual(["closed"])
  })

  it("routes a promise rejection through onError", async () => {
    const failure = fromPromise<SaveOutput, SaveInput>(async () => {
      throw new Error("save failed")
    })
    const machine = setup({
      types: {} as { context: {}; events: Events; input: SaveInput },
      actors: { failure },
    }).createMachine({
      initial: "saving",
      states: {
        saving: {
          invoke: {
            src: "failure",
            input: { documentId: "doc-3" },
            onError: "failed",
          },
        },
        failed: { type: "final" },
      },
    })
    const actor = createActor(machine, {
      input: { documentId: "doc-3" },
    }).start()

    await Promise.resolve()
    await Promise.resolve()

    expect(actor.getSnapshot().value).toBe("failed")
    expect(actor.getSnapshot().status).toBe("done")
  })

  it("owns named after timers by state and cancels them on exit", () => {
    const clock = new FakeClock()
    const machine = createMachine(
      {
        initial: "waiting",
        states: {
          waiting: { after: { SHORT: "expired" }, on: { TICK: "cancelled" } },
          expired: { type: "final" },
          cancelled: { type: "final" },
        },
      },
      { delays: { SHORT: 10 } },
    )
    const actor = createActor(machine, { clock }).start()

    expect(clock.size).toBe(1)
    actor.send({ type: "TICK" })
    expect(clock.size).toBe(0)
    clock.fireAll()
    expect(actor.getSnapshot().value).toBe("cancelled")
  })
})
