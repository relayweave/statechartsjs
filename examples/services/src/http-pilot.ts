import {
  createActor,
  fromPromise,
  restoreActor,
  waitFor,
} from "@relayweave/statecharts"
import { fromMutation } from "@relayweave/statecharts-query"
import type { QueryClient } from "@tanstack/query-core"
import { createApiClient } from "./api-client.js"
import { parseCommand, sameCommand } from "./api-contract.js"
import type { Receipt, SaveCommand } from "./api-contract.js"
import { startPilotApi } from "./api-server.js"
import { createSaveMachine, decodeSaveContext } from "./save-machine.js"

/** Real loopback HTTP I/O, with a controlled failure and lost acknowledgement. */
export async function runHttpPilot(
  provider: "custom" | "query",
  client?: QueryClient,
) {
  if (provider === "query" && !client)
    throw new Error("Query requires the application's existing QueryClient")
  const server = await startPilotApi({
    failFirstRequest: true,
    holdFirstAcknowledgement: true,
  })
  const api = createApiClient(server.url)
  const deliveries: Promise<Receipt>[] = []
  const save = (input: SaveCommand, signal?: AbortSignal): Promise<Receipt> => {
    const delivery = api.save(input, signal)

    deliveries.push(delivery)

    return delivery
  }

  let machine = createSaveMachine(
    fromPromise<Receipt, SaveCommand>(({ input, signal }) =>
      save(input, signal),
    ),
  )

  if (provider === "query" && client)
    machine = machine.provide({
      actors: {
        save: fromMutation<Receipt, Error, SaveCommand>(client, {
          mutation: {
            mutationKey: ["http-pilot", "save"],
            mutationFn: (input) => save(input),
            retry: false,
          },
        }),
      },
    })
  const actor = createActor(machine)
  let restored: typeof actor | undefined
  const states: string[] = []
  const command: SaveCommand = {
    operationId: `pilot-${provider}`,
    title: "API-backed draft",
    email: "owner@example.com",
  }

  actor.subscribe((snapshot) => states.push(String(snapshot.value)))

  try {
    actor.start()
    actor.send({ type: "REVIEW" })
    const validation = {
      state: actor.getSnapshot().value,
      message: actor.getSnapshot().context.error,
      requests: server.requests,
    }

    actor.send({ type: "EDIT", title: command.title, email: command.email })
    actor.send({ type: "REVIEW" })
    const failed = waitFor(actor, (snapshot) => snapshot.matches("error"), {
      timeout: 5000,
    })

    actor.send({ type: "SAVE", operationId: command.operationId })
    const failure = await failed

    actor.send({ type: "RETRY" })
    await server.committed
    const checkpoint = actor.getPersistedSnapshot()

    actor.send({ type: "NAVIGATE" })

    // Reconcile with the actual server before a synchronous restart policy approves anything.
    const reconciled = await api.reconcile(command.operationId)

    if (!reconciled || !sameCommand(reconciled, command))
      throw new Error("Reconciliation did not confirm this command")
    const persisted: unknown = JSON.parse(JSON.stringify(checkpoint))

    restored = restoreActor(machine, {
      snapshot: persisted,
      restore: {
        context: decodeSaveContext,
        restartInvocations(invocation, context) {
          return (
            invocation.id === "save" &&
            invocation.src === "save" &&
            invocation.logicType === "promise" &&
            context.command !== null &&
            sameCommand(parseCommand(invocation.input), context.command) &&
            sameCommand(context.command, reconciled)
          )
        },
      },
    })
    restored.subscribe((snapshot) =>
      states.push(`restored:${String(snapshot.value)}`),
    )
    const saved = waitFor(restored, (snapshot) => snapshot.matches("saved"), {
      timeout: 5000,
    })

    restored.start()
    const completed = await saved

    server.releaseAcknowledgement()
    const outcomes = await Promise.allSettled(deliveries)

    return {
      provider,
      validation,
      failure: failure.context.error,
      states,
      receipt: completed.output,
      attempts: completed.context.attempts,
      commits: server.commits,
      requests: server.requests,
      navigation: {
        state: actor.getSnapshot().value,
        receipt: actor.getSnapshot().context.receipt,
      },
      lateDelivery: outcomes[1]?.status,
      terminalCheckpoint: restored.getPersistedSnapshot().state.status,
    }
  } finally {
    actor.stop()
    restored?.stop()
    server.releaseAcknowledgement()
    await server.close()
  }
}
