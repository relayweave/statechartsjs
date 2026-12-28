import { createActor } from "@relayweave/statecharts"
import { expect, it } from "vitest"
import { createReview } from "../src/flow.js"

it("validates a draft, handles a failed custom save, and retries to a terminal receipt", async () => {
  let calls = 0
  const actor = createActor(
    createReview(async (title) => {
      if (++calls === 1) throw new Error("controlled failure")

      return `receipt:${title}`
    }),
  )
  const failed = Promise.withResolvers<void>()
  const completed = Promise.withResolvers<void>()

  actor.subscribe({
    next(snapshot) {
      if (snapshot.matches("error")) failed.resolve()

      if (snapshot.status === "done") completed.resolve()
    },
    error: completed.reject,
  })
  actor.start()
  actor.send({ type: "REVIEW" })
  expect(actor.getSnapshot().matches("editing")).toBe(true)
  actor.send({ type: "EDIT", title: "Ready" })
  actor.send({ type: "REVIEW" })
  expect(actor.getSnapshot().matches("review")).toBe(true)
  actor.send({ type: "APPROVE" })
  await failed.promise
  actor.send({ type: "RETRY" })
  await completed.promise
  expect(actor.getSnapshot().output).toBe("receipt:Ready")
  expect(calls).toBe(2)
  actor.stop()
})
