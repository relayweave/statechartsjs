//#region machine
import {
  assign,
  createActor,
  emit,
  event,
  payload,
  setup,
} from "@relayweave/statecharts"

export const batchMachine = setup<{
  context: { items: string[] }
  emitted: { type: "itemAdded"; count: number }
  output: { items: readonly string[] }
}>()({
  events: { ADD: payload<{ item: string }>(), COMMIT: event() },
}).createMachine({
  id: "batch",
  context: { items: [] },
  output: ({ context }) => ({ items: context.items }),
  initial: "collecting",
  states: {
    collecting: {
      on: {
        ADD: {
          actions: [
            assign(({ context, event: added }) => ({
              items: [...context.items, added.item],
            })),
            emit(({ context }) => ({
              type: "itemAdded",
              count: context.items.length,
            })),
          ],
        },
        COMMIT: "committed",
      },
    },
    committed: { type: "final" },
  },
})
//#endregion machine

//#region lifecycle
export function lifecycle() {
  const actor = createActor(batchMachine)
  const seen: string[] = []

  actor.send({ type: "ADD", item: "early" }) // not started: queued until start()
  const before = actor.getSnapshot().status // "active", but nothing has run

  actor.subscribe((snapshot) =>
    seen.push(`${snapshot.status}:${snapshot.context.items.join(",")}`),
  )
  actor.start()
  actor.start() // a second start does nothing
  actor.send({ type: "ADD", item: "a" })
  actor.stop()
  actor.send({ type: "ADD", item: "b" }) // stopped: ignored

  return { before, seen, last: actor.getSnapshot() }
}
//#endregion lifecycle

//#region emit
export function listen() {
  const actor = createActor(batchMachine)
  const counts: number[] = []
  const subscription = actor.on("itemAdded", (added) =>
    counts.push(added.count),
  )

  actor.start()
  actor.send({ type: "ADD", item: "a" })
  actor.send({ type: "ADD", item: "b" })
  subscription.unsubscribe()
  actor.send({ type: "ADD", item: "c" })

  return { counts, items: actor.getSnapshot().context.items }
}
//#endregion emit

//#region waitFor
import { waitFor, type WaitForOptions } from "@relayweave/statecharts"

export const createBatch = () => createActor(batchMachine)

export async function committedItems(
  actor: ReturnType<typeof createBatch>,
  options?: WaitForOptions,
) {
  const snapshot = await waitFor(
    actor,
    (current) => current.matches("committed"),
    options,
  )

  return snapshot.output?.items
}
//#endregion waitFor
