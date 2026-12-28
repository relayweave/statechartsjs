import {
  assign,
  createActor,
  event,
  setup,
  waitFor,
} from "@relayweave/statecharts"
import type { Clock, EventFrom, Snapshot } from "@relayweave/statecharts"
import { expect, expectTypeOf, test, vi } from "vitest"
import {
  checkout,
  fixedPricing,
  poller,
  pricing,
  sendAll,
  withEventMap,
  withEventUnion,
  lamp,
  lampIsDim,
  untypedLamp,
  untypedLampMatches,
} from "./typing-machines"
import type {
  CheckoutEvent,
  LookupInput,
  LookupOutput,
} from "./typing-machines"

class FakeClock implements Clock {
  readonly delays: number[] = []
  private readonly callbacks = new Map<number, () => void>()
  private next = 0

  setTimeout(callback: () => void, delay: number): number {
    const id = ++this.next

    this.delays.push(delay)
    this.callbacks.set(id, callback)

    return id
  }

  clearTimeout(id: unknown): void {
    this.callbacks.delete(id as number)
  }

  fireAll(): void {
    const due = [...this.callbacks.values()]

    this.callbacks.clear()

    for (const callback of due) callback()
  }
}

test("the setup contract types input, output and emitted events", () => {
  const actor = createActor(checkout, { input: { orderId: "A-1" } })
  const paid: string[] = []

  actor.on("checkout.paid", (message) => paid.push(message.orderId))
  actor.start()
  expect(actor.getSnapshot().context).toEqual({ orderId: "A-1", paid: null })

  actor.send({ type: "PAY", total: 12.5 })

  expect(paid).toEqual(["A-1"])
  expect(actor.getSnapshot().status).toBe("done")
  expect(actor.getSnapshot().output).toEqual({ orderId: "A-1", paid: 12.5 })
  expectTypeOf(actor.getSnapshot().output).toEqualTypeOf<
    { orderId: string; paid: number | null } | undefined
  >()
})

test("event types are not runtime validators", () => {
  const actor = createActor(checkout, { input: { orderId: "A-2" } }).start()

  // The cast silences the compiler, which is the only thing that checks payloads.
  actor.send({ type: "PAY" } as never)

  expect(actor.getSnapshot().status).toBe("done")
  expect(actor.getSnapshot().context.paid).toBeUndefined()
})

test("an event map and an explicit union describe the same events", () => {
  const mapped = createActor(withEventMap).start()
  const unioned = createActor(withEventUnion).start()
  const message: EventFrom<typeof withEventMap> &
    EventFrom<typeof withEventUnion> = { type: "RENAME", title: "Docs" }

  mapped.send(message)
  unioned.send(message)
  expect(mapped.getSnapshot().context.title).toBe("Docs")
  expect(unioned.getSnapshot().context.title).toBe("Docs")

  mapped.send({ type: "CLEAR" })
  unioned.send({ type: "CLEAR" })
  expect(mapped.getSnapshot().context.title).toBe("")
  expect(unioned.getSnapshot().context.title).toBe("")
})

test("named actions, guards and delays resolve through the registries", () => {
  const clock = new FakeClock()
  const actor = createActor(poller, { clock }).start()

  actor.send({ type: "FAIL" })
  expect(actor.getSnapshot().value).toBe("backoff")
  expect(actor.getSnapshot().context.failures).toBe(1)
  clock.fireAll()
  expect(actor.getSnapshot().value).toBe("waiting")

  actor.send({ type: "FAIL" })
  clock.fireAll()
  actor.send({ type: "FAIL" })
  clock.fireAll()
  expect(actor.getSnapshot().context.failures).toBe(3)
  expect(clock.delays).toEqual([200, 400, 800])

  // canRetry is now false: the event is ignored and no timer starts.
  actor.send({ type: "FAIL" })
  expect(actor.getSnapshot().value).toBe("waiting")
  expect(actor.getSnapshot().context.failures).toBe(3)
  expect(clock.delays).toHaveLength(3)

  actor.send({ type: "RESET" })
  expect(actor.getSnapshot().context.failures).toBe(0)
  actor.stop()
})

test("provide swaps an implementation without changing the original", async () => {
  const fetchSpy = vi.fn<(url: string) => Promise<Response>>(async () =>
    Response.json({ price: 99 }),
  )

  vi.stubGlobal("fetch", fetchSpy)

  try {
    const swapped = createActor(fixedPricing).start()

    swapped.send({ type: "ASK", sku: "tea" })
    await waitFor(swapped, (snapshot) => snapshot.context.price !== null)
    expect(swapped.getSnapshot().context.price).toBe(10)
    expect(fetchSpy).not.toHaveBeenCalled()

    const original = createActor(pricing).start()

    original.send({ type: "ASK", sku: "tea" })
    await waitFor(original, (snapshot) => snapshot.context.price !== null)
    expect(original.getSnapshot().context.price).toBe(99)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("/quotes/tea")
  } finally {
    vi.unstubAllGlobals()
  }
})

test("EventFrom and the actor helpers extract the inferred types", () => {
  type Expected = { type: "PAY"; total: number } | { type: "CANCEL" }

  expectTypeOf<CheckoutEvent>().toExtend<Expected>()
  expectTypeOf<Expected>().toExtend<CheckoutEvent>()
  expectTypeOf<LookupInput>().toEqualTypeOf<{ sku: string }>()
  expectTypeOf<LookupOutput>().toEqualTypeOf<{ price: number }>()

  const actor = createActor(checkout, { input: { orderId: "A-3" } }).start()

  sendAll((message) => actor.send(message), [{ type: "CANCEL" }])
  expect(actor.getSnapshot().value).toBe("cancelled")
})

test("the runtime rejects an empty event map", () => {
  expect(() => setup<{ context: object }>()({ events: {} as never })).toThrow(
    /nonempty event descriptor map/,
  )
})

test("extend returns a new setup and leaves the original unchanged", () => {
  const base = setup<{ context: { n: number } }>()({ events: { GO: event() } })
  const extended = base.extend({ actions: { noop: () => {} } })

  const withName = createActor(
    extended.createMachine({ entry: "noop", context: { n: 0 } }),
  ).start()

  expect(withName.getSnapshot().status).toBe("active")
  // The original registers no names, so the compiler accepts any string; the
  // missing implementation surfaces when an actor is created.
  expect(() =>
    createActor(base.createMachine({ entry: "noop", context: { n: 0 } })),
  ).toThrow(/action "noop" \(machine\.entry\)/)
})

test("matches only accepts state paths the machine declares", () => {
  const actor = createActor(lamp).start()

  expect(lampIsDim()).toBe(false)
  actor.send({ type: "TOGGLE" })
  actor.send({ type: "DIM" })
  expect(actor.getSnapshot().matches("on.dim")).toBe(true)
  expect(actor.getSnapshot().matches({ on: "dim" })).toBe(true)
  // What the compiler rejects would silently be false at runtime.
  const untyped: Pick<Snapshot, "matches"> = actor.getSnapshot()

  expect(untyped.matches("dim")).toBe(false)
})

test("a machine without setup accepts any string in matches", () => {
  expect(untypedLampMatches()).toBe(false)
  expect(createActor(untypedLamp).getSnapshot().matches("off")).toBe(true)
})

test("a history pseudostate is not a state path: it is never active", () => {
  const author = setup()({ events: { LEAVE: event(), BACK: event() } })
  const machine = author.createMachine({
    initial: "working",
    states: {
      working: {
        initial: "reading",
        states: { reading: {}, recent: { type: "history" } },
      },
      paused: { on: { BACK: "working.recent" } },
    },
  })
  const snapshot = createActor(machine).start().getSnapshot()
  const untyped: Pick<Snapshot, "matches"> = snapshot

  expect(snapshot.matches("working.reading")).toBe(true)
  // @ts-expect-error `recent` is a history pseudostate, never a state to match
  snapshot.matches("working.recent")
  expect(untyped.matches("working.recent")).toBe(false)
})

test("context is deeply readonly in callbacks and snapshots, and assign builds new values", () => {
  const mutate = Math.random() > 2
  const cart = setup<{
    context: { items: string[]; user: { tags: string[] } }
    events: { type: "ADD"; item: string }
  }>()({}).createMachine({
    context: { items: [], user: { tags: [] } },
    on: {
      ADD: {
        actions: [
          ({ context }) => {
            if (!mutate) return
            // @ts-expect-error context arrays are readonly
            context.items.push("x")
            // @ts-expect-error so are arrays nested in objects
            context.user.tags.push("x")
          },
          assign(({ context, event: add }) => ({
            items: [...context.items, add.item],
          })),
        ],
      },
    },
  })
  const actor = createActor(cart).start()

  actor.send({ type: "ADD", item: "a" })
  actor.send({ type: "ADD", item: "b" })
  expect(actor.getSnapshot().context.items).toEqual(["a", "b"])

  if (mutate) {
    // @ts-expect-error the snapshot's context is readonly
    actor.getSnapshot().context.items.push("y")
  }
})
