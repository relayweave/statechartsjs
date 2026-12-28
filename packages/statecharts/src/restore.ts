import { createRestoredActor } from "./actor.js"
import { getModel } from "./engine.js"
import { prepareResume } from "./persistence.js"
import type {
  Actor,
  EventObject,
  Machine,
  RestoreActorOptions,
} from "./types.js"

/**
 * Creates an actor that resumes from a checkpoint produced by `actor.getPersistedSnapshot()` or
 * `persistCheckpoints`. The checkpoint is untrusted: it is validated against the machine's id,
 * version and definition, the context goes through your `restore.context` decoder, and pending
 * services are only restarted when `restore.restartInvocations` approves them (or the service is
 * declared `restartSafe`). Throws a `TypeError` with the offending checkpoint path when anything
 * does not match; nothing starts before every check has passed.
 *
 * Call `start()` on the returned actor to restart pending services and timers.
 */
export function restoreActor<
  C,
  E extends EventObject,
  I,
  O,
  Em extends EventObject,
  P extends string,
  V,
>(
  machine: Machine<C, E, I, O, Em, P, V>,
  options: RestoreActorOptions<NoInfer<C>>,
): Actor<C, E, I, O, Em, P, V> {
  const resume = prepareResume(
    getModel(machine),
    options.snapshot,
    options.restore,
  )

  return createRestoredActor(machine, options, resume)
}
