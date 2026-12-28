import { createActor, fromPromise, waitFor } from "@relayweave/statecharts"
import { expect, test } from "vitest"
import { noteMachine } from "./note.machine"
import type { Note } from "./note.machine"

// Replaces the real `save` service. Each call is recorded, and the test decides
// when that request resolves or fails.
function controlledSave() {
  const calls: {
    input: { title: string }
    resolve: (note: Note) => void
    reject: (error: unknown) => void
  }[] = []
  const save = fromPromise<Note, { title: string }>(
    ({ input }) =>
      new Promise((resolve, reject) => {
        calls.push({ input, resolve, reject })
      }),
  )

  return { calls, machine: noteMachine.provide({ actors: { save } }) }
}

test("saves the title and records the note id", async () => {
  const { calls, machine } = controlledSave()
  const actor = createActor(machine).start()

  actor.send({ type: "EDIT", title: "Release notes" })
  actor.send({ type: "SAVE" })

  expect(actor.getSnapshot().value).toBe("saving")
  expect(calls[0]?.input).toEqual({ title: "Release notes" })

  calls[0]?.resolve({ id: "note-1" })
  const saved = await waitFor(actor, (snapshot) => snapshot.matches("saved"))

  expect(saved.context.noteId).toBe("note-1")
  actor.stop()
})

test("a failed save keeps the title and retries with it", async () => {
  const { calls, machine } = controlledSave()
  const actor = createActor(machine).start()

  actor.send({ type: "EDIT", title: "Release notes" })
  actor.send({ type: "SAVE" })
  calls[0]?.reject(new Error("Save failed with 503"))

  const failed = await waitFor(actor, (snapshot) => snapshot.matches("failed"))

  expect(failed.context.error).toBe("Save failed with 503")
  expect(failed.context.title).toBe("Release notes")

  actor.send({ type: "RETRY" })
  expect(calls).toHaveLength(2)
  expect(calls[1]?.input).toEqual({ title: "Release notes" })

  calls[1]?.resolve({ id: "note-2" })
  const saved = await waitFor(actor, (snapshot) => snapshot.matches("saved"))

  expect(saved.context.noteId).toBe("note-2")
  actor.stop()
})
