import { createActor } from "@relayweave/statecharts"
import type { Clock } from "@relayweave/statecharts"
import { expect, test } from "vitest"
import {
  createProfileApi,
  createProfileMachine,
  demoProfile,
  unownedWork,
} from "./calling-apis"
import type { Profile, ProfileApi } from "./calling-apis"

import type { UnhandledActorError } from "@relayweave/statecharts"

/** Collects actor failures that nobody subscribed to, instead of printing them. */
function captureReports() {
  const reports: UnhandledActorError[] = []

  return {
    reports,
    reportError: (error: UnhandledActorError) => {
      reports.push(error)
    },
  }
}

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

type Request = {
  id: string
  signal: AbortSignal
  resolve(profile: Profile): void
  reject(error: unknown): void
}

/** A client whose responses the test settles by hand. */
function controlledApi() {
  const requests: Request[] = []
  const api: ProfileApi = {
    loadProfile(id, signal) {
      const deferred = Promise.withResolvers<Profile>()

      requests.push({
        id,
        signal,
        resolve: deferred.resolve,
        reject: deferred.reject,
      })

      return deferred.promise
    },
  }

  return { api, requests }
}

/** Drains promise continuations that are already queued; no timers involved. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve()
}

test("the service receives typed input and onDone stores the output", async () => {
  const { api, requests } = controlledApi()
  const actor = createActor(createProfileMachine(api)).start()

  actor.send({ type: "LOAD", id: "u-1" })
  expect(actor.getSnapshot().value).toBe("loading")
  expect(requests.map((request) => request.id)).toEqual(["u-1"])

  requests[0]?.resolve({ id: "u-1", name: "Ada" })
  await settle()

  expect(actor.getSnapshot().value).toBe("loaded")
  expect(actor.getSnapshot().context.profile).toEqual({
    id: "u-1",
    name: "Ada",
  })
  actor.stop()
})

test("onError moves to failed, and a timer retries within the attempt budget", async () => {
  const { api, requests } = controlledApi()
  const clock = new FakeClock()
  const actor = createActor(createProfileMachine(api), { clock }).start()

  actor.send({ type: "LOAD", id: "u-1" })
  requests[0]?.reject(new Error("503"))
  await settle()

  expect(actor.getSnapshot().value).toBe("failed")
  expect(actor.getSnapshot().context.error).toBe("503")
  expect(actor.getSnapshot().context.attempts).toBe(1)
  expect(clock.delays).toEqual([100])

  clock.fireAll()
  expect(actor.getSnapshot().value).toBe("loading")
  expect(actor.getSnapshot().context.attempts).toBe(2)
  expect(actor.getSnapshot().context.error).toBeNull()
  expect(requests).toHaveLength(2)

  requests[1]?.resolve({ id: "u-1", name: "Ada" })
  await settle()
  expect(actor.getSnapshot().value).toBe("loaded")
  actor.stop()
})

test("after the last attempt the machine waits in failed for an explicit retry", async () => {
  const { api, requests } = controlledApi()
  const clock = new FakeClock()
  const actor = createActor(createProfileMachine(api), { clock }).start()

  actor.send({ type: "LOAD", id: "u-1" })

  for (let attempt = 0; attempt < 3; attempt++) {
    requests[attempt]?.reject(new Error("503"))
    await settle()
    clock.fireAll()
  }

  // Delays grow with each attempt; the third failure schedules a timer whose
  // guard no longer passes, so the machine stays in failed.
  expect(clock.delays).toEqual([100, 200, 400])
  expect(actor.getSnapshot().value).toBe("failed")
  expect(actor.getSnapshot().context.attempts).toBe(3)
  expect(requests).toHaveLength(3)

  actor.send({ type: "RETRY" })
  expect(actor.getSnapshot().value).toBe("loading")
  expect(actor.getSnapshot().context.attempts).toBe(1)
  expect(requests).toHaveLength(4)
  actor.stop()
})

test("leaving the state aborts the signal and ignores the late result", async () => {
  const { api, requests } = controlledApi()
  const actor = createActor(createProfileMachine(api)).start()

  actor.send({ type: "LOAD", id: "u-1" })
  expect(requests[0]?.signal.aborted).toBe(false)

  actor.send({ type: "CANCEL" })
  expect(requests[0]?.signal.aborted).toBe(true)
  expect(actor.getSnapshot().value).toBe("idle")

  // The request was not rolled back anywhere: it simply no longer matters here.
  requests[0]?.resolve({ id: "u-1", name: "Ada" })
  await settle()
  expect(actor.getSnapshot().value).toBe("idle")
  expect(actor.getSnapshot().context.profile).toBeNull()
  actor.stop()
})

test("an abort rejection after cancelling does not reach onError", async () => {
  const { api, requests } = controlledApi()
  const actor = createActor(createProfileMachine(api)).start()

  actor.send({ type: "LOAD", id: "u-1" })
  actor.send({ type: "CANCEL" })
  requests[0]?.reject(requests[0].signal.reason)
  await settle()

  expect(actor.getSnapshot().value).toBe("idle")
  expect(actor.getSnapshot().context.error).toBeNull()
  actor.stop()
})

test("stopping the actor aborts the request in flight", () => {
  const { api, requests } = controlledApi()
  const actor = createActor(createProfileMachine(api)).start()

  actor.send({ type: "LOAD", id: "u-1" })
  actor.stop()
  expect(requests[0]?.signal.aborted).toBe(true)
})

test("the fetch-based client forwards the signal and maps HTTP errors", async () => {
  const calls: { url: string; signal: AbortSignal | null | undefined }[] = []
  const responses = [
    Response.json({ id: "u-1", name: "Ada" }),
    Response.json({ error: "missing" }, { status: 404 }),
  ]
  const fakeFetch: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), signal: init?.signal })

    const response = responses.shift()

    if (!response) throw new Error("unexpected request")

    return response
  }

  const api = createProfileApi("https://api.test", fakeFetch)
  const controller = new AbortController()

  await expect(api.loadProfile("u-1", controller.signal)).resolves.toEqual({
    id: "u-1",
    name: "Ada",
  })
  await expect(api.loadProfile("u-2", controller.signal)).rejects.toMatchObject(
    { name: "ApiError", status: 404 },
  )
  await expect(api.loadProfile("u-2", controller.signal)).rejects.toThrow(
    "unexpected request",
  )
  expect(calls[0]).toEqual({
    url: "https://api.test/profiles/u-1",
    signal: controller.signal,
  })
})

test("a machine over the real client sends the actor's signal to fetch", async () => {
  const signals: (AbortSignal | null | undefined)[] = []
  const fakeFetch: typeof fetch = (_input, init) => {
    signals.push(init?.signal)

    const pending = Promise.withResolvers<Response>()

    init?.signal?.addEventListener("abort", () =>
      pending.reject(init.signal?.reason),
    )

    return pending.promise
  }

  const actor = createActor(
    createProfileMachine(createProfileApi("https://api.test", fakeFetch)),
  ).start()

  actor.send({ type: "LOAD", id: "u-1" })
  expect(signals[0]?.aborted).toBe(false)
  actor.send({ type: "CANCEL" })
  expect(signals[0]?.aborted).toBe(true)
  expect(actor.getSnapshot().value).toBe("idle")
  actor.stop()
})

test("a promise-returning action puts the actor in the error state", () => {
  const { reports, reportError } = captureReports()

  const actor = createActor(unownedWork, { reportError }).start()

  actor.send({ type: "SAVE" })
  expect(actor.getSnapshot().status).toBe("error")
  expect(actor.getSnapshot().error).toBeInstanceOf(TypeError)
  expect(actor.getSnapshot().error).toMatchObject({
    message: expect.stringContaining("invoked fromPromise/fromCallback"),
  })
  expect(reports).toHaveLength(1)
})

test("the demo client fails once, then the retry timer recovers", async () => {
  const clock = new FakeClock()
  const actor = createActor(demoProfile, { clock }).start()

  actor.send({ type: "LOAD", id: "u-1" })
  await settle()
  expect(actor.getSnapshot().value).toBe("failed")
  expect(actor.getSnapshot().context.error).toBe("Service unavailable")

  clock.fireAll()
  await settle()
  expect(actor.getSnapshot().value).toBe("loaded")
  expect(actor.getSnapshot().context.profile?.name).toBe("Ada Lovelace")
  actor.stop()
})
