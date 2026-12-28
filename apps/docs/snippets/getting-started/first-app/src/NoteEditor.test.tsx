// @vitest-environment jsdom
import { fromPromise } from "@relayweave/statecharts"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, test } from "vitest"
import { NoteEditor } from "./NoteEditor"
import { noteMachine } from "./note.machine"
import type { Note } from "./note.machine"

afterEach(cleanup)

// Renders the editor with a `save` service the test controls.
function controlledEditor() {
  const calls: {
    resolve: (note: Note) => void
    reject: (error: unknown) => void
    signal: AbortSignal
  }[] = []
  const machine = noteMachine.provide({
    actors: {
      save: fromPromise<Note, { title: string }>(
        ({ signal }) =>
          new Promise((resolve, reject) => {
            calls.push({ resolve, reject, signal })
          }),
      ),
    },
  })

  return { calls, view: render(<NoteEditor machine={machine} />) }
}

const saveButton = () => screen.getByRole("button", { name: "Save" })
const cancelButton = () => screen.getByRole("button", { name: "Cancel" })
const titleInput = () => screen.getByLabelText("Title")

test("Save and Cancel follow what the machine accepts", () => {
  controlledEditor()

  expect(saveButton()).toHaveProperty("disabled", true)
  expect(cancelButton()).toHaveProperty("disabled", true)

  fireEvent.change(titleInput(), { target: { value: "Release notes" } })
  expect(saveButton()).toHaveProperty("disabled", false)

  fireEvent.click(saveButton())
  expect(screen.getByRole("status").textContent).toBe("Saving…")
  expect(saveButton()).toHaveProperty("disabled", true)
  expect(cancelButton()).toHaveProperty("disabled", false)
  expect(titleInput()).toHaveProperty("disabled", true)
})

test("a failed save shows the error and Retry saves again", async () => {
  const { calls } = controlledEditor()

  fireEvent.change(titleInput(), { target: { value: "Release notes" } })
  fireEvent.click(saveButton())
  await act(async () => calls[0]?.reject(new Error("Save failed with 503")))

  expect(screen.getByRole("alert").textContent).toContain(
    "Save failed with 503",
  )

  fireEvent.click(screen.getByRole("button", { name: "Retry" }))
  expect(calls).toHaveLength(2)
  expect(screen.getByRole("status").textContent).toBe("Saving…")

  await act(async () => calls[1]?.resolve({ id: "note-2" }))
  expect(screen.getByRole("status").textContent).toBe("Saved as note-2")
})

test("unmounting the component aborts an in-flight request", async () => {
  const { calls, view } = controlledEditor()

  fireEvent.change(titleInput(), { target: { value: "Release notes" } })
  fireEvent.click(saveButton())
  expect(calls[0]?.signal.aborted).toBe(false)

  view.unmount()
  await Promise.resolve() // the actor stops in a microtask after unmount
  expect(calls[0]?.signal.aborted).toBe(true)
})
