import { createActor } from "@relayweave/statecharts"
import { reviewMachine } from "./review"

const actor = createActor(reviewMachine)

actor.subscribe((snapshot) => console.log(snapshot.value))
actor.start()

actor.send({ type: "SUBMIT" }) // ignored: the guard rejects an empty title
actor.send({ type: "EDIT", title: "Statecharts 101" })
actor.send({ type: "SUBMIT" })
actor.send({ type: "APPROVE" })

const snapshot = actor.getSnapshot()

console.log(snapshot.matches("published"), snapshot.status)
actor.stop()
