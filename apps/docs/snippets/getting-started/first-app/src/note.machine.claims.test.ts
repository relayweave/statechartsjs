import { createActor, fromPromise, waitFor } from "@relayweave/statecharts"
import { afterEach, expect, test, vi } from "vitest"
import { noteMachine } from "./note.machine"
import type { Note } from "./note.machine"
import { createNotesApi } from "./notes-api"

afterEach(() => {
  vi.unstubAllGlobals()
})

function neverSettles() {
  return noteMachine.provide({
    actors: {
      save: fromPromise<Note, { title: string }>(() => new Promise(() => {})),
    },
  })
}

test("SAVE is only available with a title and never while saving", () => {
  const actor = createActor(neverSettles()).start()

  expect(actor.getSnapshot().can({ type: "SAVE" })).toBe(false)
  actor.send({ type: "SAVE" })
  expect(actor.getSnapshot().value).toBe("editing")

  actor.send({ type: "EDIT", title: "   " })
  expect(actor.getSnapshot().can({ type: "SAVE" })).toBe(false)

  actor.send({ type: "EDIT", title: "Release notes" })
  expect(actor.getSnapshot().can({ type: "SAVE" })).toBe(true)

  actor.send({ type: "SAVE" })
  expect(actor.getSnapshot().can({ type: "SAVE" })).toBe(false)
  expect(actor.getSnapshot().can({ type: "CANCEL" })).toBe(true)
  expect(actor.getSnapshot().can({ type: "EDIT", title: "x" })).toBe(false)

  actor.send({ type: "EDIT", title: "ignored while saving" })
  expect(actor.getSnapshot().context.title).toBe("Release notes")
  expect(actor.getSnapshot().value).toBe("saving")
  actor.stop()
})

test("cancelling aborts the request and ignores its late result", async () => {
  const { promise, resolve } = Promise.withResolvers<Note>()
  let signal: AbortSignal | undefined
  const machine = noteMachine.provide({
    actors: {
      save: fromPromise<Note, { title: string }>(
        ({ signal: requestSignal }) => {
          signal = requestSignal

          return promise
        },
      ),
    },
  })
  const actor = createActor(machine).start()

  actor.send({ type: "EDIT", title: "Release notes" })
  actor.send({ type: "SAVE" })
  expect(signal?.aborted).toBe(false)

  actor.send({ type: "CANCEL" })
  expect(signal?.aborted).toBe(true)
  expect(actor.getSnapshot().value).toBe("editing")

  resolve({ id: "late" })
  await promise
  await Promise.resolve()

  expect(actor.getSnapshot().value).toBe("editing")
  expect(actor.getSnapshot().context.noteId).toBe("")
  actor.stop()
})

test("the default service posts the title with the machine's abort signal", async () => {
  const fetchMock = vi.fn<
    (url: string, init?: RequestInit) => Promise<Response>
  >(async () => new Response(JSON.stringify({ id: "note-9" }), { status: 201 }))

  vi.stubGlobal("fetch", fetchMock)

  const actor = createActor(noteMachine).start()

  actor.send({ type: "EDIT", title: "Release notes" })
  actor.send({ type: "SAVE" })

  const saved = await waitFor(actor, (snapshot) => snapshot.matches("saved"))
  const [url, init] = fetchMock.mock.calls[0] ?? []

  expect(url).toBe("/api/notes")
  expect(init?.method).toBe("POST")
  expect(init?.body).toBe(JSON.stringify({ title: "Release notes" }))
  expect(init?.signal).toBeInstanceOf(AbortSignal)
  expect(saved.context.noteId).toBe("note-9")
  actor.stop()
})

test("the default service turns a non-2xx response into the failed state", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { status: 503 })),
  )

  const actor = createActor(noteMachine).start()

  actor.send({ type: "EDIT", title: "Release notes" })
  actor.send({ type: "SAVE" })

  const failed = await waitFor(actor, (snapshot) => snapshot.matches("failed"))

  expect(failed.context.error).toBe("Save failed with 503")
  actor.stop()
})

test("the stand-in API fails its first request, then saves with a new id", () => {
  const handle = createNotesApi()
  const body = JSON.stringify({ title: "Release notes" })

  expect(handle(body).status).toBe(503)

  const second = handle(body)

  expect(second.status).toBe(201)
  expect(JSON.parse(second.body)).toEqual({
    id: "note-2",
    title: "Release notes",
  })
})
