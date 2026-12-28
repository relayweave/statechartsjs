import { expectTypeOf } from "vitest"
import { createActor, fromCallback, setup, restoreActor } from "../src/index.js"
import type { ActorLogic } from "../src/index.js"

type Context = { readonly count: number }
type Input = { seed: number }
type Output = { count: number }
type Emitted = { type: "saved"; count: number }

export function checkedActorBoundaries(): void {
  const machine = setup<{
    context: Context
    events: { type: "INCREMENT" }
    input: Input
    output: Output
    emitted: Emitted
  }>()({}).createMachine({
    context: ({ input }) => ({ count: input.seed }),
    output: ({ context }) => ({ count: context.count }),
    initial: "ready",
    states: {
      ready: {
        on: { INCREMENT: { actions: () => {} } },
      },
    },
  })
  const actor = createActor(machine, { input: { seed: 1 } })

  expectTypeOf(actor.getSnapshot().context).toEqualTypeOf<Readonly<Context>>()
  expectTypeOf(actor.getSnapshot().output).toEqualTypeOf<Output | undefined>()
  actor.send({ type: "INCREMENT" })
  actor.on("saved", (event) => {
    expectTypeOf(event.type).toEqualTypeOf<"saved">()
    expectTypeOf(event.count).toEqualTypeOf<number>()
  })

  // @ts-expect-error normal input must retain the machine's input type
  createActor(machine, { input: { seed: "bad" } })
  // @ts-expect-error required input cannot be omitted
  createActor(machine)
  restoreActor(machine, {
    // @ts-expect-error restored actors cannot also receive normal input
    input: { seed: 1 },
    snapshot: actor.getPersistedSnapshot(),
    restore: { context: (_value) => ({ count: 1 }) },
  })
  createActor(machine, {
    input: { seed: 1 },
    // @ts-expect-error createActor does not restore checkpoints
    snapshot: actor.getPersistedSnapshot(),
  })
  const restored = restoreActor(machine, {
    snapshot: actor.getPersistedSnapshot(),
    restore: { context: (_value) => ({ count: 1 }) },
  })

  expectTypeOf(restored.getSnapshot().context).toEqualTypeOf<
    Readonly<Context>
  >()
  restoreActor(machine, {
    snapshot: actor.getPersistedSnapshot(),
    restore: {
      // @ts-expect-error restore decoder cannot widen machine context
      context: (_value) => ({ count: "bad" }),
    },
  })
  restoreActor(machine, {
    snapshot: actor.getPersistedSnapshot(),
    restore: {
      // @ts-expect-error restore decoders are synchronous
      context: async (_value) => ({ count: 1 }),
    },
  })
  restoreActor(machine, {
    snapshot: actor.getPersistedSnapshot(),
    restore: {
      context: (_value) => ({ count: 1 }),
      // @ts-expect-error restart policy is synchronous and boolean-valued
      restartInvocations: async () => true,
    },
  })
  // @ts-expect-error event payload and event name remain machine-authoritative
  actor.send({ type: "UNKNOWN" })
  // @ts-expect-error emitted event names remain machine-authoritative
  actor.on("missing", () => {})

  const callback = fromCallback<{ type: "MESSAGE" }, void>(() => () => {})

  expectTypeOf(callback.run).returns.toEqualTypeOf<void | (() => void)>()

  // Public ActorLogic must preserve runtime's promise/callback distinction.
  // @ts-expect-error callback logic cannot return asynchronous work
  const asyncCallback: ActorLogic<void, void> = {
    logicType: "callback",
    run: async () => {},
  }
  // @ts-expect-error promise logic settles through its result, not a disposer
  const promiseDisposer: ActorLogic<void, void> = {
    logicType: "promise",
    run: () => () => {},
  }

  void asyncCallback
  void promiseDisposer
}
