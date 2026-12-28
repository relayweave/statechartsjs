import { expect, it } from "vitest"
import {
  assign,
  createActor,
  createMachine,
  fromCallback,
  fromPromise,
  setup,
} from "../src/index.js"
import type { PersistedSnapshot } from "../src/index.js"

import type { UnhandledActorError } from "../src/index.js"

/** Collects actor failures that nobody subscribed to, instead of printing them. */
function captureReports() {
  const reports: UnhandledActorError[] = []

  return {
    reports,
    reportError: (error: UnhandledActorError) => {
      reports.push(error)
    },
  }
}

it.each(["exit", "transition", "entry"] as const)(
  "keeps the last committed snapshot when a %s action fails",
  (phase) => {
    const failure = new Error(`${phase} failed`)
    const cleanups: string[] = []
    let entries = 0
    let guards = 0
    const crash = () => {
      throw failure
    }

    const model = setup({
      types: {} as {
        context: { count: number }
        events: { type: "WARM" } | { type: "GO" }
        output: number
      },
    }).createMachine({
      id: `failed-${phase}`,
      version: "1",
      context: { count: 0 },
      initial: "a",
      output: ({ context }) => context.count,
      invoke: {
        src: fromCallback<never, void>(() => () => {
          cleanups.push("root")
        }),
      },
      on: {
        WARM: {
          actions: assign(({ context }) => ({ count: context.count + 1 })),
        },
      },
      states: {
        a: {
          invoke: {
            src: fromCallback<never, void>(() => () => {
              cleanups.push("a")
            }),
          },
          exit: phase === "exit" ? crash : undefined,
          on: {
            GO: {
              guard: () => {
                guards++

                return true
              },
              target: "b",
              actions:
                phase === "transition"
                  ? [
                      crash,
                      assign(({ context }) => ({ count: context.count + 10 })),
                    ]
                  : assign(({ context }) => ({ count: context.count + 10 })),
            },
          },
        },
        b: {
          type: "final",
          entry: [
            phase === "entry"
              ? crash
              : () => {
                  entries++
                },
            assign(({ context }) => ({ count: context.count + 100 })),
          ],
        },
      },
    })
    const actor = createActor(model)
    const errors: unknown[] = []
    let completions = 0

    actor.subscribe({
      error: (error) => errors.push(error),
      complete: () => {
        completions++
      },
    })
    actor.start()
    actor.send({ type: "WARM" })
    actor.send({ type: "GO" })
    expect(actor.getSnapshot()).toMatchObject({
      value: "a",
      context: { count: 1 },
      status: "error",
      error: failure,
    })
    expect(actor.getSnapshot().output).toBeUndefined()
    expect(actor.getPersistedSnapshot().state).toMatchObject({
      context: { count: 1 },
      status: "error",
    })
    expect(entries).toBe(0)
    expect(guards).toBe(1)
    expect(errors).toEqual([failure])
    expect(completions).toBe(0)
    expect(cleanups).toEqual(["a", "root"])
  },
)

it.each(["stop", "error", "done", "exit"] as const)(
  "rejects checkpoints inside %s cleanup and accepts the subsequent settled state",
  (operation) => {
    const { reports, reportError } = captureReports()

    const rejected: unknown[] = []
    const accepted: PersistedSnapshot[] = []
    const model = createMachine({
      id: `cleanup-${operation}`,
      version: "1",
      context: { count: 4 },
      initial: "watching",
      states: {
        watching: {
          invoke: {
            src: fromCallback<never, void>(() => () => {
              try {
                accepted.push(actor.getPersistedSnapshot())
              } catch (error) {
                rejected.push(error)
              }
            }),
          },
          on: {
            CRASH: {
              actions: () => {
                throw new Error("action failed")
              },
            },
            FINISH: "done",
            LEAVE: "next",
          },
        },
        next: {},
        done: { type: "final" },
      },
    })
    const actor = createActor(model, { reportError }).start()

    if (operation === "stop") actor.stop()
    else
      actor.send({
        type:
          operation === "error"
            ? "CRASH"
            : operation === "done"
              ? "FINISH"
              : "LEAVE",
      })
    expect(accepted).toEqual([])
    expect(rejected).toHaveLength(1)
    expect(rejected[0]).toBeInstanceOf(Error)
    expect(String(rejected[0])).toContain("quiescent")
    expect(actor.getPersistedSnapshot().state).toMatchObject({
      context: { count: 4 },
      status:
        operation === "stop"
          ? "stopped"
          : operation === "error"
            ? "error"
            : operation === "done"
              ? "done"
              : "active",
    })
    actor.stop()

    expect(reports).toHaveLength(operation === "error" ? 1 : 0)
  },
)

it("rejects a checkpoint from normal promise-settlement cleanup before its completion event", async () => {
  const result = Promise.withResolvers<string>()
  const finished = Promise.withResolvers<void>()
  let accepted = false
  let cleanupError: unknown
  const model = setup({
    actors: {
      load: fromPromise<string, void>(({ signal }) => {
        signal.addEventListener(
          "abort",
          () => {
            try {
              actor.getPersistedSnapshot()
              accepted = true
            } catch (error) {
              cleanupError = error
            }
          },
          { once: true },
        )

        return result.promise
      }),
    },
  }).createMachine({
    id: "settlement-checkpoint",
    version: "1",
    initial: "loading",
    states: {
      loading: { invoke: { src: "load", onDone: "ready" } },
      ready: {},
    },
  })
  const actor = createActor(model)

  actor.subscribe((snapshot) => {
    if (snapshot.matches("ready")) finished.resolve()
  })
  actor.start()
  result.resolve("loaded")
  await finished.promise
  expect(accepted).toBe(false)
  expect(cleanupError).toBeInstanceOf(Error)
  expect(String(cleanupError)).toContain("quiescent")
  expect(actor.getPersistedSnapshot().state.status).toBe("active")
  expect(actor.getSnapshot().matches("ready")).toBe(true)
  actor.stop()
})

it.each(["hidden value", "hidden accessor", "class array"] as const)(
  "rejects %s array data instead of losing it in a checkpoint",
  (kind) => {
    let reads = 0

    class Rows extends Array<number> {}
    const rows = kind === "class array" ? new Rows(1, 2) : [1, 2]

    if (kind === "hidden value")
      Object.defineProperty(rows, "extra", { value: "important metadata" })

    if (kind === "hidden accessor")
      Object.defineProperty(rows, "extra", {
        get: () => {
          reads++

          return "metadata"
        },
      })
    const actor = createActor(
      createMachine({ version: "1", context: () => ({ rows }) }),
    ).start()

    try {
      expect(() => actor.getPersistedSnapshot()).toThrow(
        kind === "class array" ? /class instances/ : /extra array properties/,
      )
      expect(reads).toBe(0)
    } finally {
      actor.stop()
    }
  },
)

it("preserves ordinary frozen array data in checkpoints", () => {
  const actor = createActor(
    createMachine({
      version: "1",
      context: () => ({ rows: Object.freeze([1, 2]) }),
    }),
  ).start()

  expect(actor.getPersistedSnapshot().state.context).toEqual({ rows: [1, 2] })
  actor.stop()
})
