import type { ActorOptions, RestoreActorOptions } from "@relayweave/statecharts"
import { restoreActor } from "@relayweave/statecharts"
import { useActorRef, useSelector } from "@relayweave/statecharts-react"
import { useEffect, useMemo, useState } from "react"
import type { AppContext } from "../app.js"
import { createTaskMachine, taskRestoreOptions } from "../app.js"
import type { View } from "../shared/contracts.js"
import { viewSchema } from "../shared/contracts.js"
import { createTaskApi } from "./api.js"
import { persistTaskCheckpoint, readTaskCheckpoint } from "./checkpoint.js"

const machine = createTaskMachine(createTaskApi())

function initialOptions(): {
  options: ActorOptions<{ view: View }> | RestoreActorOptions<AppContext>
  warning: string | null
} {
  let view: View = "today"

  if (typeof window === "undefined")
    return { options: { input: { view } }, warning: null }

  try {
    const parsedView = viewSchema.safeParse(
      decodeURIComponent(window.location.hash.slice(1)),
    )

    if (parsedView.success) view = parsedView.data
    const snapshot = readTaskCheckpoint(window)

    if (snapshot === undefined)
      return { options: { input: { view } }, warning: null }
    const options = taskRestoreOptions(snapshot)

    // Validate untrusted execution data without starting effects; useActorRef owns the real instance.
    restoreActor(machine, options)

    return {
      options,
      warning:
        "Recovered an unfinished change. Checking the server before continuing.",
    }
  } catch (error: unknown) {
    return {
      options: { input: { view } },
      warning:
        error instanceof Error
          ? `Recovery checkpoint was not usable: ${error.message}`
          : "Recovery storage is unavailable. Tasks are still stored by the local API.",
    }
  }
}

export function useTaskdesk() {
  const initial = useMemo(initialOptions, [])
  const [warning, setWarning] = useState(initial.warning)
  const actor = useActorRef(machine, initial.options)
  const snapshot = useSelector(actor, (value) => value)

  useEffect(() => {
    const subscription = actor.subscribe(() => {
      try {
        persistTaskCheckpoint(actor, window)
      } catch (error: unknown) {
        setWarning(
          error instanceof Error
            ? `Browser recovery could not be saved: ${error.message}`
            : "Browser recovery storage is unavailable.",
        )
      }
    })

    return () => subscription.unsubscribe()
  }, [actor])
  useEffect(() => {
    window.history.replaceState(
      null,
      "",
      `#${encodeURIComponent(snapshot.context.view)}`,
    )
  }, [snapshot.context.view])
  useEffect(() => {
    const refresh = (): void => actor.send({ type: "REFRESH" })

    window.addEventListener("focus", refresh)

    return () => window.removeEventListener("focus", refresh)
  }, [actor])

  return { actor, snapshot, warning, clearWarning: () => setWarning(null) }
}
