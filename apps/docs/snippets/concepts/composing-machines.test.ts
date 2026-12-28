import {
  createActor,
  createMachine,
  emit,
  event,
  fromCallback,
  fromPromise,
  setup,
  type InspectionEvent,
  type PersistedSnapshot,
  restoreActor,
} from "@relayweave/statecharts"
import { expect, test } from "vitest"
import {
  cartMachine,
  createBackOffice,
  createBus,
  createFulfilment,
  createOrder,
  createWorker,
  shippingMachine,
  type Authorize,
  type Bus,
  type Job,
  type PaymentResult,
} from "./composing-machines"

/** Lets promise continuations run; no timers involved. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve()
}

/** An authorization the test resolves by hand. */
function controlledAuthorize() {
  const calls: {
    amountCents: number
    signal: AbortSignal
    result: PromiseWithResolvers<string>
  }[] = []
  const authorize: Authorize = (amountCents, signal) => {
    const result = Promise.withResolvers<string>()

    calls.push({ amountCents, signal, result })

    return result.promise
  }

  return { authorize, calls }
}

type OrderContext = {
  totalCents: number
  receipt: PaymentResult | null
  failure: string | null
}
const decodeOrder = (value: unknown) => value as OrderContext
const decodePayment = (value: unknown) => value

test("a child machine takes typed input and completes the invocation with its typed output", async () => {
  const { authorize, calls } = controlledAuthorize()
  const seen: InspectionEvent[] = []
  const actor = createActor(createOrder(authorize), {
    inspect: (record) => seen.push(record),
  }).start()

  actor.send({ type: "PAY" })
  // The parent's `input` function ran at entry; the child passed it on.
  expect(calls.map((call) => call.amountCents)).toEqual([4200])
  expect(actor.getSnapshot().value).toBe("paying")

  calls[0]?.result.resolve("A-1")
  await settle()

  expect(actor.getSnapshot().value).toBe("settled")
  expect(actor.getSnapshot().context.receipt).toEqual({
    outcome: "approved",
    code: "A-1",
  })
  // The invocation id names the completion event the parent handled.
  expect(
    seen.some(
      (record) => record.event?.type === "relayweave.done.actor.payment",
    ),
  ).toBe(true)
})

test("a failure the child handles is a result: the parent sees onDone, not onError", async () => {
  const { authorize, calls } = controlledAuthorize()
  const actor = createActor(createOrder(authorize)).start()

  actor.send({ type: "PAY" })
  calls[0]?.result.reject(new Error("card declined"))
  await settle()

  expect(actor.getSnapshot().value).toBe("settled")
  expect(actor.getSnapshot().context.receipt).toEqual({
    outcome: "declined",
    code: null,
  })
})

test("a failure the child does not handle reaches the parent's onError; without one it fails the parent", async () => {
  const fragile = createMachine({
    invoke: {
      src: fromPromise<void, void>(() => Promise.reject(new Error("boom"))),
    },
  })
  const guarded = createMachine({
    initial: "running",
    states: {
      running: { invoke: { id: "fragile", src: fragile, onError: "failed" } },
      failed: {},
    },
  })
  const unguarded = createMachine({ invoke: { src: fragile } })
  const errors: unknown[] = []
  const first = createActor(guarded).start()
  const second = createActor(unguarded)

  second.subscribe({ error: (error) => errors.push(error) })
  second.start()
  await settle()

  expect(first.getSnapshot().value).toBe("failed")
  expect(second.getSnapshot().status).toBe("error")
  expect(errors).toEqual([new Error("boom")])
})

test("leaving the invoking state stops the child's own services and ignores its late output", async () => {
  const { authorize, calls } = controlledAuthorize()
  const actor = createActor(createOrder(authorize)).start()

  actor.send({ type: "PAY" })
  actor.send({ type: "ABORT" })

  expect(actor.getSnapshot().value).toBe("cart")
  // The child was stopped, which aborted the promise service inside it.
  expect(calls[0]?.signal.aborted).toBe(true)

  calls[0]?.result.resolve("late")
  await settle()

  expect(actor.getSnapshot().value).toBe("cart")
  expect(actor.getSnapshot().context.receipt).toBeNull()
})

test("the parent cannot see into or address the child", () => {
  const { authorize } = controlledAuthorize()
  const actor = createActor(createOrder(authorize)).start()

  actor.send({ type: "PAY" })
  const snapshot = actor.getSnapshot()

  // Only the parent's own states are active; the child's `authorizing` is not.
  expect(snapshot.value).toBe("paying")
  expect(snapshot.active.some((id) => id.includes("authorizing"))).toBe(false)
  expect("children" in snapshot).toBe(false)
  // The whole public actor surface: no child lookup, spawn or send-to-child.
  expect(Object.keys(actor).toSorted()).toEqual([
    "getPersistedSnapshot",
    "getSnapshot",
    "on",
    "send",
    "start",
    "stop",
    "subscribe",
  ])
})

test("events a child emits are not forwarded to the parent's listeners", () => {
  const child = setup<{ emitted: { type: "pinged" } }>()({
    events: { NOOP: event() },
  }).createMachine({
    initial: "idle",
    states: { idle: { entry: emit({ type: "pinged" }) } },
  })
  const parent = setup<{ emitted: { type: "pinged" } }>()({
    events: { NOOP: event() },
    actors: { child },
  }).createMachine({ invoke: { src: "child" } })
  const seen: InspectionEvent[] = []
  const heard: string[] = []
  const actor = createActor(parent, { inspect: (record) => seen.push(record) })

  actor.on("pinged", () => heard.push("pinged"))
  actor.start()

  const emits = seen.filter((record) => record.type === "emit")

  expect(emits).toHaveLength(1) // the child did emit...
  expect(emits[0]?.actorId).not.toBe(seen[0]?.actorId) // ...from its own actor,
  expect(heard).toEqual([]) // ...and the parent's `on` never heard it.
})

test("a checkpoint carries the child's state; a pending service inside it needs restart approval", async () => {
  const first = controlledAuthorize()
  const actor = createActor(createOrder(first.authorize)).start()

  actor.send({ type: "PAY" })
  const stored = JSON.parse(
    JSON.stringify(actor.getPersistedSnapshot()),
  ) as PersistedSnapshot

  actor.stop()

  const [payment] = stored.invocations

  expect(payment).toMatchObject({ id: "payment", logicType: "machine" })
  expect(payment?.snapshot?.invocations[0]).toMatchObject({
    id: "authorization",
    logicType: "promise",
    input: { amountCents: 4200 },
  })

  const second = controlledAuthorize()
  const restore = {
    context: decodeOrder,
    childContext: decodePayment,
  }

  expect(() =>
    restoreActor(createOrder(second.authorize), { snapshot: stored, restore }),
  ).toThrow(/requires explicit restart approval/)

  const approved: (readonly string[])[] = []
  const restored = restoreActor(createOrder(second.authorize), {
    snapshot: stored,
    restore: {
      ...restore,
      restartInvocations: (invocation) => {
        approved.push(invocation.path)

        return true
      },
    },
  }).start()

  expect(approved).toEqual([["payment", "authorization"]])
  // The child resumed inside `paying`; its service restarted with saved input.
  expect(restored.getSnapshot().value).toBe("paying")
  expect(second.calls.map((call) => call.amountCents)).toEqual([4200])

  // The old actor's pending promise cannot reach the restored actor.
  first.calls[0]?.result.resolve("old")
  await settle()
  expect(restored.getSnapshot().value).toBe("paying")

  second.calls[0]?.result.resolve("A-2")
  await settle()
  expect(restored.getSnapshot().context.receipt).toEqual({
    outcome: "approved",
    code: "A-2",
  })
})

test("one actor's emitted events feed another's mailbox, inside the sender's step", () => {
  const { cart, shipping, stop } = createFulfilment()

  cart.send({ type: "CHECKOUT", orderId: "o-1" })
  // Already delivered when `send` returns: no async hop between them.
  expect(shipping.getSnapshot().context.prepared).toEqual(["o-1"])

  cart.send({ type: "CHECKOUT", orderId: "o-2" })
  expect(shipping.getSnapshot().context.prepared).toEqual(["o-1", "o-2"])
  expect(cart.getSnapshot().context.orders).toBe(2)
  stop()
})

test("the wiring ends when you disconnect it; the actors keep running", () => {
  const { cart, shipping, disconnect, stop } = createFulfilment()

  disconnect()
  cart.send({ type: "CHECKOUT", orderId: "o-1" })

  expect(cart.getSnapshot().context.orders).toBe(1)
  expect(shipping.getSnapshot().context.prepared).toEqual([])
  expect(shipping.getSnapshot().status).toBe("active")
  stop()
})

test("finishing or stopping one actor does not touch the other unless your wiring does", () => {
  // Only the application's `complete` handler closes shipping on finish.
  const wired = createFulfilment()

  wired.cart.send({ type: "CLOSE_SHOP" })
  expect(wired.cart.getSnapshot().status).toBe("done")
  expect(wired.shipping.getSnapshot().value).toBe("shut")

  // `complete` also fires on stop(), so the same wiring closes shipping then.
  const stopped = createFulfilment()

  stopped.cart.stop()
  expect(stopped.shipping.getSnapshot().value).toBe("shut")

  // The same two machines with no wiring are independent.
  const cart = createActor(cartMachine).start()
  const shipping = createActor(shippingMachine).start()

  cart.stop()
  expect(cart.getSnapshot().status).toBe("stopped")
  expect(shipping.getSnapshot().status).toBe("active")
  shipping.stop()
})

test("sending to an actor that has stopped is silently dropped; the sender is unaffected", () => {
  const { cart, shipping } = createFulfilment()

  shipping.stop()
  cart.send({ type: "CHECKOUT", orderId: "o-1" })

  expect(shipping.getSnapshot().status).toBe("stopped")
  expect(shipping.getSnapshot().context.prepared).toEqual([])
  expect(cart.getSnapshot().status).toBe("active")
  expect(cart.getSnapshot().context.orders).toBe(1)
  cart.stop()
})

test("a callback service bridges a channel into its state: events arrive only while the state is active", () => {
  const office = createBackOffice()

  expect(office.bus.size).toBe(1) // subscribed on entry
  office.cart.send({ type: "CHECKOUT", orderId: "o-1" })
  expect(office.worker.getSnapshot().context.handled).toEqual(["o-1"])

  office.worker.send({ type: "PAUSE" })
  expect(office.bus.size).toBe(0) // disposer ran on exit

  // Nobody is subscribed: the bus does not buffer, so this one is lost.
  office.cart.send({ type: "CHECKOUT", orderId: "o-2" })

  office.worker.send({ type: "RESUME" })
  expect(office.bus.size).toBe(1)
  office.cart.send({ type: "CHECKOUT", orderId: "o-3" })
  expect(office.worker.getSnapshot().context.handled).toEqual(["o-1", "o-3"])

  office.stop()
  expect(office.bus.size).toBe(0)
})

test("a callback service's disposer runs once per invocation, and a late publish after disposal does nothing", () => {
  const bus = createBus<Job>()
  let disposals = 0
  let listener: ((job: Job) => void) | undefined
  const spied: Bus<Job> = {
    get size() {
      return bus.size
    },
    publish: bus.publish,
    subscribe(next) {
      listener = next
      const dispose = bus.subscribe(next)

      return () => {
        disposals++
        dispose()
      }
    },
  }
  const worker = createActor(createWorker(spied)).start()

  worker.send({ type: "PAUSE" })
  expect(disposals).toBe(1)
  worker.send({ type: "RESUME" })
  worker.stop()
  worker.stop()
  expect(disposals).toBe(2)

  // A producer that fires after it was told to stop cannot move the machine.
  listener?.({ type: "JOB", id: "late" })
  expect(worker.getSnapshot().context.handled).toEqual([])
  expect(worker.getSnapshot().status).toBe("stopped")
})

test("a callback service has no channel from the machine to the service", () => {
  const received: string[][] = []
  const machine = setup({
    types: {} as { events: { type: "GO" } },
    actors: {
      probe: fromCallback<{ type: "GO" }, void>((args) => {
        received.push(Object.keys(args).toSorted())
      }),
    },
  }).createMachine({ invoke: { src: "probe" } })

  createActor(machine).start().stop()

  // Input and signal in; sendBack and sendError out. Nothing else.
  expect(received).toEqual([["input", "sendBack", "sendError", "signal"]])
})

test("a callback service reports failure through sendError, which follows onError", () => {
  let fail: ((error: unknown) => void) | undefined
  const machine = setup({
    types: {} as { events: { type: "GO" } },
    actors: {
      source: fromCallback<{ type: "GO" }, void>(({ sendError }) => {
        fail = sendError
      }),
    },
  }).createMachine({
    initial: "open",
    states: {
      open: { invoke: { src: "source", onError: "broken" } },
      broken: {},
    },
  })
  const actor = createActor(machine).start()

  fail?.(new Error("socket closed"))
  expect(actor.getSnapshot().value).toBe("broken")
})
