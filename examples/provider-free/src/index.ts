import { createActor } from "@relayweave/statecharts"
import { describeSnapshot } from "./format.js"
import { createReview } from "./flow.js"

const model = createReview(async (title) => `receipt:${title}`)
const actor = createActor(model)
const { promise, resolve, reject } = Promise.withResolvers<void>()

actor.subscribe({
  next(snapshot) {
    console.log(describeSnapshot(snapshot))

    if (snapshot.status === "done") resolve()
  },
  error: reject,
})
actor.start()
actor.send({ type: "EDIT", title: "Provider-free" })
actor.send({ type: "REVIEW" })
actor.send({ type: "APPROVE" })
await promise
actor.stop()
