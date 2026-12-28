import { createElement } from "react"
import { setup } from "@relayweave/statecharts"
import type { StateValueFrom } from "@relayweave/statecharts"
import { useActorRef, useMachine, useSelector } from "../src/index.js"

const requiredInputMachine = setup({
  types: {} as {
    context: { id: string }
    events: { type: "NOOP" }
    input: { id: string }
  },
}).createMachine({
  context: ({ input }) => ({ id: input.id }),
  initial: "ready",
  states: { ready: {} },
})

export function ValidConsumer() {
  const actor = useActorRef(requiredInputMachine, { input: { id: "order-1" } })
  const [snapshot, send, machineActor] = useMachine(requiredInputMachine, {
    input: { id: "order-2" },
  })

  const lazy = useActorRef(requiredInputMachine, () => ({
    input: { id: "order-3" },
  }))

  send({ type: "NOOP" })
  lazy.send({ type: "NOOP" })

  return createElement(
    "span",
    null,
    `${actor.getSnapshot().context.id}:${snapshot.context.id}:${machineActor.getSnapshot().status}`,
  )
}

export function InvalidConsumers() {
  // @ts-expect-error required input cannot be omitted
  useActorRef(requiredInputMachine)
  // @ts-expect-error required input payload is checked
  useActorRef(requiredInputMachine, { input: { id: 42 } })
  // @ts-expect-error a lazy options function must still return the input
  useActorRef(requiredInputMachine, () => ({}))
  // @ts-expect-error useMachine has the same required-input contract
  useMachine(requiredInputMachine)

  return null
}

const statefulMachine = setup({
  types: {} as { context: Record<string, never>; events: { type: "GO" } },
}).createMachine({
  context: {},
  initial: "idle",
  states: { idle: { on: { GO: "busy" } }, busy: {} },
})

export function checkedStatePaths() {
  const [snapshot] = useMachine(statefulMachine)
  const actor = useActorRef(statefulMachine)

  const value: StateValueFrom<typeof statefulMachine> = snapshot.value

  // @ts-expect-error the snapshot value is the machine's state value, not any value
  const notAValue: number = snapshot.value

  void value
  void notAValue
  snapshot.matches("busy")
  // @ts-expect-error useMachine keeps the machine's state paths
  snapshot.matches("missing")
  useSelector(actor, (current) => current.matches("idle"))
  // @ts-expect-error useSelector keeps the machine's state paths
  useSelector(actor, (current) => current.matches("missing"))
}
