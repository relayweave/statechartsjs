import { setup } from "@relayweave/statecharts"
import type { Snapshot } from "@relayweave/statecharts"
import { useActorRef, useMachine, useSelector } from "../src/index.js"

const typedMachine = setup<{
  context: { id: string }
  events: { type: "RENAME"; id: string } | { type: "CLOSE" }
  input: { id: string }
  output: { id: string }
  emitted: { type: "NOTICE"; readonly id: string }
}>()({}).createMachine({
  context: ({ input }) => ({ id: input.id }),
  initial: "ready",
  output: ({ context }) => ({ id: context.id }),
  states: { ready: {} },
})

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false
type Assert<T extends true> = T

export function checkedReactAdapterTypes(): void {
  const actor = useActorRef(typedMachine, { input: { id: "order-1" } })
  const [snapshot, send] = useMachine(typedMachine, {
    input: { id: "order-2" },
  })

  const output: { id: string } | undefined = snapshot.output
  const event: { type: "RENAME"; id: string } | { type: "CLOSE" } = {
    type: "RENAME",
    id: "order-3",
  }
  const emitted = actor.on("NOTICE", (notice) => {
    const id: string = notice.id

    // @ts-expect-error emitted event fields are readonly by their declaration
    notice.id = "changed"
    void id
  })

  send(event)
  // @ts-expect-error send accepts only the machine's declared event union
  send({ type: "RENAME", id: 42 })
  // @ts-expect-error output is preserved as the machine's declared output
  const wrongOutput: number | undefined = snapshot.output

  useSelector(actor, (current) => {
    const id: string = current.context.id

    // @ts-expect-error selector snapshots retain readonly context
    current.context.id = "changed"
    // @ts-expect-error selector snapshots cannot add fields to borrowed context
    const extra = current.context.extra

    void extra

    return id
  })

  useSelector(
    // @ts-expect-error selector cannot demand context absent from the borrowed actor
    actor,
    (
      current: Snapshot<
        { id: string; extra: number },
        unknown,
        { id: string },
        { type: "RENAME"; id: string } | { type: "CLOSE" }
      >,
    ) => current.context.extra,
  )

  // @ts-expect-error restore decoder must return the machine context type
  useActorRef(typedMachine, {
    snapshot: {},
    restore: { context: (_value) => 42 },
  })
  // @ts-expect-error a lazy options function is checked the same way
  useActorRef(typedMachine, () => ({
    snapshot: {},
    restore: { context: (_value: unknown) => 42 },
  }))
  useActorRef(typedMachine, () => ({
    snapshot: {},
    restore: { context: (_value: unknown) => ({ id: "restored" }) },
  }))
  // @ts-expect-error restored actor options cannot be weakened with ordinary input
  useActorRef(typedMachine, {
    snapshot: {},
    restore: { context: (_value) => ({ id: "restored" }) },
    input: { id: "new" },
  })
  // @ts-expect-error restore decoder context remains checked for useMachine
  useMachine(typedMachine, {
    snapshot: {},
    restore: { context: (_value) => ({ id: 42 }) },
  })

  type SnapshotContext = Assert<Equal<typeof snapshot.context.id, string>>
  const snapshotContext: SnapshotContext = true

  void output
  void wrongOutput
  void emitted
  void snapshotContext
}
