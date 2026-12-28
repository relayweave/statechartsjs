import {
  createActor,
  createMachine,
  fromPromise,
  initialTransition,
  transition,
  waitFor,
} from "@relayweave/statecharts"
import { expect, test, vi } from "vitest"
import { ManualClock, uploader } from "./testing"
import type { UploadResult } from "./testing"

//#region controlled
/** An upload service whose result the test settles by hand. */
function controlledUpload() {
  const calls: {
    input: { name: string }
    signal: AbortSignal
    resolve(result: UploadResult): void
    reject(error: unknown): void
  }[] = []
  const upload = fromPromise<UploadResult, { name: string }>(
    ({ input, signal }) => {
      const request = Promise.withResolvers<UploadResult>()

      calls.push({
        input,
        signal,
        resolve: request.resolve,
        reject: request.reject,
      })

      return request.promise
    },
  )

  return { upload, calls }
}
//#endregion controlled

test("pure transitions plan the next snapshot without running anything", () => {
  //#region pure
  const track = vi.fn<() => void>()
  const { upload, calls } = controlledUpload()
  const machine = uploader.provide({ actions: { track }, actors: { upload } })

  const [initial] = initialTransition(machine)
  const [uploading, effects] = transition(machine, initial, {
    type: "PICK",
    name: "cat.png",
  })

  expect(initial.value).toBe("idle") // the snapshot you passed in is unchanged
  expect(uploading.value).toBe("uploading")
  expect(uploading.context.name).toBe("cat.png")

  // Effects describe imperative work. Nothing has run.
  expect(effects).toContainEqual(
    expect.objectContaining({ type: "action", name: "track" }),
  )
  expect(effects.some((effect) => effect.type === "start")).toBe(true)
  expect(track).not.toHaveBeenCalled()
  expect(calls).toHaveLength(0)

  // A rejected guard changed nothing: the same snapshot, with no effects.
  const [ignored, ignoredEffects] = transition(machine, initial, {
    type: "PICK",
    name: "",
  })

  expect(ignored).toBe(initial)
  expect(ignoredEffects).toEqual([])
  //#endregion pure
})

test("effects: false runs guards and assignments but no services, timers or actions", () => {
  //#region no-effects
  const track = vi.fn<() => void>()
  const { upload, calls } = controlledUpload()
  const clock = new ManualClock()
  const actor = createActor(
    uploader.provide({ actions: { track }, actors: { upload } }),
    {
      clock,
      effects: false,
    },
  ).start()

  actor.send({ type: "PICK", name: "cat.png" })

  expect(actor.getSnapshot().value).toBe("uploading")
  expect(actor.getSnapshot().context.name).toBe("cat.png")
  expect(track).not.toHaveBeenCalled()
  expect(calls).toHaveLength(0)
  expect(clock.pending).toBe(0)
  //#endregion no-effects

  actor.stop()
})

test("an injected clock fires the timeout, and leaving the state aborts the service", () => {
  //#region clock-test
  const { upload, calls } = controlledUpload()
  const clock = new ManualClock()
  const actor = createActor(
    uploader.provide({
      actions: { track: vi.fn<() => void>() },
      actors: { upload },
    }),
    {
      clock,
    },
  ).start()

  actor.send({ type: "PICK", name: "cat.png" })
  expect(clock.pending).toBe(1)

  clock.advance(4999)
  expect(actor.getSnapshot().value).toBe("uploading")

  clock.advance(1)
  expect(actor.getSnapshot().value).toBe("timedOut")
  expect(calls[0]?.signal.aborted).toBe(true)
  //#endregion clock-test

  expect(clock.pending).toBe(0)
  actor.stop()
})

test("cancelling clears the timeout", () => {
  const { upload } = controlledUpload()
  const clock = new ManualClock()
  const actor = createActor(
    uploader.provide({
      actions: { track: vi.fn<() => void>() },
      actors: { upload },
    }),
    {
      clock,
    },
  ).start()

  actor.send({ type: "PICK", name: "cat.png" })
  actor.send({ type: "CANCEL" })
  expect(clock.pending).toBe(0)
  actor.stop()
})

test("a controlled service settles when the test says so", async () => {
  //#region controlled-test
  const { upload, calls } = controlledUpload()
  const actor = createActor(
    uploader.provide({
      actions: { track: vi.fn<() => void>() },
      actors: { upload },
    }),
    { clock: new ManualClock() },
  ).start()

  actor.send({ type: "PICK", name: "cat.png" })
  expect(calls[0]?.input).toEqual({ name: "cat.png" })

  calls[0]?.resolve({ url: "/files/cat.png" })

  const done = await waitFor(actor, (snapshot) => snapshot.matches("done"))

  expect(done.context.url).toBe("/files/cat.png")
  //#endregion controlled-test
})

test("waitFor rejects when its own timeout elapses, and leaves the actor running", async () => {
  const { upload } = controlledUpload()
  const actor = createActor(
    uploader.provide({
      actions: { track: vi.fn<() => void>() },
      actors: { upload },
    }),
    { clock: new ManualClock() },
  ).start()

  //#region wait-timeout
  const waitClock = new ManualClock()
  const waiting = waitFor(actor, (snapshot) => snapshot.matches("done"), {
    timeout: 1000,
    clock: waitClock,
  })

  waitClock.advance(1000)

  await expect(waiting).rejects.toThrow("Timeout of 1000 ms exceeded")
  //#endregion wait-timeout

  expect(actor.getSnapshot().status).toBe("active")
  expect(waitClock.pending).toBe(0)
  actor.stop()
})

test("waitFor rejects with the abort reason and never touches the actor", async () => {
  const actor = createActor(uploader).start()

  //#region wait-signal
  const controller = new AbortController()
  const waiting = waitFor(actor, (snapshot) => snapshot.matches("done"), {
    signal: controller.signal,
  })

  controller.abort(new Error("page closed"))

  await expect(waiting).rejects.toThrow("page closed")
  //#endregion wait-signal

  expect(actor.getSnapshot().status).toBe("active")
  const late = waitFor(actor, () => false, { signal: controller.signal })

  await expect(late).rejects.toThrow("page closed")
  actor.stop()
})

test("waitFor can wait before start and rejects if the actor ends first", async () => {
  const { upload } = controlledUpload()
  const actor = createActor(
    uploader.provide({
      actions: { track: vi.fn<() => void>() },
      actors: { upload },
    }),
    { clock: new ManualClock() },
  )
  //#region wait-lifecycle
  const reached = waitFor(actor, (snapshot) => snapshot.matches("uploading"))

  actor.start() // waitFor never starts or stops the actor for you
  actor.send({ type: "PICK", name: "cat.png" })
  await expect(reached).resolves.toMatchObject({ value: "uploading" })

  const never = waitFor(actor, (snapshot) => snapshot.matches("done"))

  actor.stop()
  await expect(never).rejects.toThrow(
    "Actor terminated without satisfying predicate",
  )
  //#endregion wait-lifecycle
})

test("a pure transition and an actor agree on the next snapshot", () => {
  const [initial] = initialTransition(uploader)
  const [planned] = transition(uploader, initial, { type: "PICK", name: "a" })
  const actor = createActor(uploader, { effects: false }).start()

  actor.send({ type: "PICK", name: "a" })

  expect(actor.getSnapshot().value).toBe(planned.value)
  expect(actor.getSnapshot().context).toEqual(planned.context)
  actor.stop()
})

test("effects: false still runs guards, and its actors cannot be checkpointed", () => {
  const guard = vi.fn<() => boolean>(() => true)
  const machine = createMachine({
    version: "1",
    initial: "a",
    states: { a: { on: { GO: { guard, target: "b" } } }, b: {} },
  })
  const actor = createActor(machine, { effects: false }).start()

  actor.send({ type: "GO" })

  expect(guard).toHaveBeenCalledTimes(1)
  expect(actor.getSnapshot().value).toBe("b")
  expect(() => actor.getPersistedSnapshot()).toThrow(/simulation/)
  actor.stop()
})

test("waitFor checks the current snapshot first and survives a throwing predicate", async () => {
  const actor = createActor(uploader).start()

  await expect(
    waitFor(actor, (snapshot) => snapshot.matches("idle")),
  ).resolves.toMatchObject({ value: "idle" })

  await expect(
    waitFor(actor, () => {
      throw new Error("bad predicate")
    }),
  ).rejects.toThrow("bad predicate")
  expect(actor.getSnapshot().status).toBe("active")
  actor.stop()
})

test("snapshot.can asks whether a guard would let an event through", () => {
  const [initial] = initialTransition(uploader)

  expect(initial.can({ type: "PICK", name: "" })).toBe(false)
  expect(initial.can({ type: "PICK", name: "cat.png" })).toBe(true)
  expect(initial.can({ type: "CANCEL" })).toBe(false)
})
