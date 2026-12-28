import { createActor } from "@relayweave/statecharts"
import { expect, test } from "vitest"
import { createEditorMachine, createFlagsEditor } from "./why-statecharts"

function controlledPost() {
  const calls: {
    resolve: () => void
    reject: (error: Error) => void
    signal?: AbortSignal
  }[] = []
  const post = (_title: string, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      calls.push({ resolve, reject, signal })
    })

  return { calls, post }
}

test("flags: a second click sends a second request while one is in flight", () => {
  const { calls, post } = controlledPost()
  const editor = createFlagsEditor(post)

  editor.state.title = "Release notes"
  void editor.save()
  void editor.save()

  expect(calls).toHaveLength(2)
})

test("flags: a retry shows the old error and the spinner together", async () => {
  const { calls, post } = controlledPost()
  const editor = createFlagsEditor(post)

  editor.state.title = "Release notes"
  const first = editor.save()

  calls[0]?.reject(new Error("503"))
  await first
  expect(editor.state).toMatchObject({ isSaving: false, hasError: true })

  void editor.save()
  expect(editor.state).toMatchObject({ isSaving: true, hasError: true })
})

test("machine: a second SAVE while saving sends no second request", () => {
  const { calls, post } = controlledPost()
  const actor = createActor(createEditorMachine(post)).start()

  actor.send({ type: "EDIT", title: "Release notes" })
  actor.send({ type: "SAVE" })
  actor.send({ type: "SAVE" })

  expect(calls).toHaveLength(1)
  actor.stop()
})

test("machine: a retry leaves failed, so there is no old error to show", async () => {
  const { calls, post } = controlledPost()
  const actor = createActor(createEditorMachine(post)).start()

  actor.send({ type: "EDIT", title: "Release notes" })
  actor.send({ type: "SAVE" })
  calls[0]?.reject(new Error("503"))
  await Promise.resolve()
  await Promise.resolve()
  expect(actor.getSnapshot().value).toBe("failed")

  actor.send({ type: "RETRY" })
  expect(actor.getSnapshot().value).toBe("saving")
  expect(actor.getSnapshot().matches("failed")).toBe(false)
  actor.stop()
})

test("machine: cancelling aborts the request", () => {
  const { calls, post } = controlledPost()
  const actor = createActor(createEditorMachine(post)).start()

  actor.send({ type: "EDIT", title: "Release notes" })
  actor.send({ type: "SAVE" })
  expect(calls[0]?.signal?.aborted).toBe(false)

  actor.send({ type: "CANCEL" })
  expect(calls[0]?.signal?.aborted).toBe(true)
  expect(actor.getSnapshot().value).toBe("editing")
  actor.stop()
})
