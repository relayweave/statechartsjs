import { expectTypeOf } from "vitest"
import { createActor, event, payload, setup, waitFor } from "../src/index.js"

export function checkedWaitForTypes(): void {
  const machine = setup<{
    context: { count: number }
    output: { total: number }
  }>()({
    events: { ADD: payload<{ amount: number }>(), FINISH: event() },
  }).createMachine({
    context: { count: 0 },
    output: ({ context }) => ({ total: context.count }),
  })
  const actor = createActor(machine)
  const pending = waitFor(actor, (snapshot) => {
    expectTypeOf(snapshot).toEqualTypeOf<ReturnType<typeof actor.getSnapshot>>()
    snapshot.can({ type: "ADD", amount: 1 })
    // @ts-expect-error predicate snapshots retain event payload requirements
    snapshot.can({ type: "ADD" })
    // @ts-expect-error observed context remains readonly
    snapshot.context.count = 2

    return snapshot.context.count === 1
  })

  expectTypeOf(pending).toEqualTypeOf<
    Promise<ReturnType<typeof actor.getSnapshot>>
  >()
  waitFor(
    actor,
    // @ts-expect-error predicates cannot widen the actor's snapshot contract
    (snapshot: { context: { count: string }; status: "active" }) =>
      snapshot.context.count === "1",
  )
  // @ts-expect-error predicates are synchronous
  waitFor(actor, async () => true)
  // @ts-expect-error timeout must be milliseconds, not a string
  waitFor(actor, () => false, { timeout: "100" })
  // @ts-expect-error signals must be real AbortSignal contracts
  waitFor(actor, () => false, { signal: {} })
}
