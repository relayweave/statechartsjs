import {
  assign,
  createActor,
  event,
  fromPromise,
  setup,
  persistCheckpoints,
  type Actor,
  type Clock,
  type Machine,
  restoreActor,
} from "@relayweave/statecharts"

//#region machine
export type UploadRequest = (
  input: { readonly file: string },
  signal: AbortSignal,
) => Promise<{ readonly receipt: string }>

export type UploadContext = { file: string; receipt: string | null }

export function createUploadMachine(
  upload: UploadRequest,
  audit: (line: string) => void,
) {
  return setup<{ context: UploadContext }>()({
    events: { START: event() },
    actors: {
      upload: fromPromise<{ receipt: string }, { file: string }>(
        ({ input, signal }) => upload(input, signal),
      ),
    },
    delays: { giveUp: 10_000 },
  }).createMachine({
    id: "upload",
    version: "1",
    context: { file: "report.pdf", receipt: null },
    initial: "idle",
    states: {
      idle: { on: { START: "uploading" } },
      uploading: {
        entry: () => audit("entered uploading"),
        invoke: {
          id: "upload",
          src: "upload",
          input: ({ context }) => ({ file: context.file }),
          onDone: {
            target: "done",
            actions: assign(({ event: done }) => ({
              receipt: done.output.receipt,
            })),
          },
        },
        after: { giveUp: "failed" },
      },
      done: { type: "final" },
      failed: {},
    },
  })
}

export type UploadMachine = Machine<UploadContext, { type: "START" }>
//#endregion machine

//#region checkpoint
export function takeCheckpoint(machine: UploadMachine, clock: Clock): string {
  const actor = createActor(machine, { clock }).start()

  actor.send({ type: "START" })

  // Capture before stopping, from a started actor that is between events.
  const checkpoint = JSON.stringify(actor.getPersistedSnapshot())

  actor.stop()

  return checkpoint
}
//#endregion checkpoint

//#region keep
export type KeyValueStore = {
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function keepCheckpointCurrent(
  actor: Actor<UploadContext, { type: "START" }>,
  store: KeyValueStore,
  onError: (error: unknown) => void,
) {
  return persistCheckpoints(actor, {
    save: (checkpoint) => store.setItem("upload", JSON.stringify(checkpoint)),
    clear: () => store.removeItem("upload"), // done or failed: nothing to resume
    onError, // storage, quota and checkpoint failures land here
  })
}
//#endregion keep

//#region restore
export function decodeUploadContext(value: unknown): UploadContext {
  if (
    typeof value !== "object" ||
    value === null ||
    !("file" in value) ||
    typeof value.file !== "string" ||
    !("receipt" in value) ||
    (value.receipt !== null && typeof value.receipt !== "string")
  ) {
    throw new TypeError("Invalid upload context")
  }

  return { file: value.file, receipt: value.receipt }
}

export function restoreUpload(
  machine: UploadMachine,
  stored: string,
  clock: Clock,
) {
  return restoreActor(machine, {
    snapshot: JSON.parse(stored) as unknown, // untrusted until validated
    clock,
    restore: {
      context: decodeUploadContext,
      restartInvocations: (invocation, context) =>
        invocation.src === "upload" &&
        invocation.id === "upload" &&
        // Compare the captured input with the decoded context.
        typeof invocation.input === "object" &&
        invocation.input !== null &&
        "file" in invocation.input &&
        invocation.input.file === context.file,
    },
  })
}
//#endregion restore

//#region restart-safe
/**
 * A read-only lookup repeats harmlessly, so it declares itself `restartSafe`.
 * Restoring a checkpoint taken while it ran restarts it without asking
 * `restartInvocations`. Leave the option off for anything that writes.
 */
export function createPriceMachine(
  getPrice: (sku: string, signal: AbortSignal) => Promise<number>,
) {
  return setup<{ context: { sku: string; cents: number | null } }>()({
    events: { CHANGE: event() },
    actors: {
      price: fromPromise<number, { sku: string }>(
        ({ input, signal }) => getPrice(input.sku, signal),
        { restartSafe: true },
      ),
    },
  }).createMachine({
    id: "price",
    version: "1",
    context: { sku: "tea", cents: null },
    initial: "loading",
    states: {
      loading: {
        invoke: {
          id: "price",
          src: "price",
          input: ({ context }) => ({ sku: context.sku }),
          onDone: {
            target: "ready",
            actions: assign(({ event: done }) => ({ cents: done.output })),
          },
        },
      },
      ready: {},
    },
  })
}
//#endregion restart-safe
