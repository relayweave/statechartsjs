import { expect, it } from "vitest"
import {
  assign,
  createActor,
  fromCallback,
  fromPromise,
  raise,
  setup,
  type Clock,
  type PersistedSnapshot,
  restoreActor,
} from "../src/index.js"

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

class ScheduleClock implements Clock {
  time = 0
  next = 0
  readonly jobs = new Map<number, { at: number; run: () => void }>()

  now(): number {
    return this.time
  }

  setTimeout(run: () => void, delay: number): unknown {
    const id = ++this.next

    this.jobs.set(id, { at: this.time + delay, run })

    return id
  }

  clearTimeout(id: unknown): void {
    if (typeof id === "number") this.jobs.delete(id)
  }

  advance(milliseconds: number): void {
    const end = this.time + milliseconds

    for (;;) {
      const pending = [...this.jobs.entries()].filter(
        ([, job]) => job.at <= end,
      )

      pending.sort(
        (left, right) => left[1].at - right[1].at || left[0] - right[0],
      )
      const due = pending[0]

      if (!due) break
      this.time = due[1].at
      this.jobs.delete(due[0])
      due[1].run()
    }

    this.time = end
  }
}

function decodeCount(value: unknown): { count: number } {
  if (
    typeof value !== "object" ||
    value === null ||
    !("count" in value) ||
    typeof value.count !== "number"
  ) {
    throw new TypeError("count context required")
  }

  return { count: value.count }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept
    reject = decline
  })

  return { promise, resolve, reject }
}

type GenerationContext = { result: string; commits: number }

function decodeGeneration(value: unknown): GenerationContext {
  if (
    typeof value !== "object" ||
    value === null ||
    !("result" in value) ||
    typeof value.result !== "string" ||
    !("commits" in value) ||
    typeof value.commits !== "number"
  )
    throw new TypeError("generation context required")

  return { result: value.result, commits: value.commits }
}

function generationFixture() {
  const requests = [deferred<string>(), deferred<string>()]
  const lifecycle: {
    entries: number
    inputMaps: number
    starts: { input: { attempt: number }; signal: AbortSignal }[]
    errors: unknown[]
  } = { entries: 0, inputMaps: 0, starts: [], errors: [] }
  const machine = setup({
    types: {} as {
      context: GenerationContext
      events: { type: "REENTER" }
      output: string
    },
    actors: {
      work: fromPromise<string, { attempt: number }>(({ input, signal }) => {
        lifecycle.starts.push({ input, signal })

        return requests[lifecycle.starts.length - 1]!.promise
      }),
    },
  }).createMachine({
    id: "generation-schedule",
    version: "1",
    context: { result: "", commits: 0 },
    output: ({ context }) => context.result,
    initial: "working",
    states: {
      working: {
        entry: [
          () => {
            lifecycle.entries++
          },
          assign(({ context }) => ({ commits: context.commits + 1 })),
        ],
        invoke: {
          id: "request",
          src: "work",
          input: ({ context }) => {
            lifecycle.inputMaps++

            return { attempt: context.commits }
          },
          onDone: {
            target: "done",
            actions: assign(({ event }) => ({ result: event.output })),
          },
          onError: {
            target: "failed",
            actions: [
              ({ event }) => {
                lifecycle.errors.push(event.error)
              },
              assign(() => ({ result: "handled-error" })),
            ],
          },
        },
        on: { REENTER: { target: "working", reenter: true } },
      },
      done: { type: "final" },
      failed: { type: "final" },
    },
  })

  return { requests, lifecycle, machine }
}

const cancellationSchedules = (["resolve", "reject"] as const).flatMap(
  (settle) =>
    (["queued-before-cancel", "cancel-before-settle"] as const).flatMap(
      (order) =>
        (["reenter", "restore", "stop"] as const).map((operation) => ({
          settle,
          order,
          operation,
        })),
    ),
)

it.each(cancellationSchedules)(
  "$settle / $order / $operation",
  async ({ settle, order, operation }) => {
    const { requests, lifecycle, machine } = generationFixture()
    const original = createActor(machine).start()
    let current = original
    const obsoleteFailure = new Error("obsolete producer")
    const approvals: { id: string; input: unknown }[] = []
    const stoppedCaptures: PersistedSnapshot[] = []
    const settleOld = () => {
      if (settle === "resolve") requests[0]!.resolve("obsolete")
      else requests[0]!.reject(obsoleteFailure)
    }

    try {
      if (order === "queued-before-cancel") settleOld()

      if (operation === "reenter") original.send({ type: "REENTER" })
      else if (operation === "restore") {
        const checkpoint = original.getPersistedSnapshot()

        original.stop()
        current = restoreActor(machine, {
          snapshot: checkpoint,
          restore: {
            context: decodeGeneration,
            restartInvocations: ({ id, input }) => {
              approvals.push({ id, input })

              return true
            },
          },
        }).start()
      } else original.stop()

      if (order === "cancel-before-settle") settleOld()
      await requests[0]!.promise.catch(() => undefined)
      const commits = operation === "reenter" ? 2 : 1

      expect(current.getSnapshot().context).toEqual({ result: "", commits })
      expect(lifecycle.entries).toBe(commits)
      expect(lifecycle.inputMaps).toBe(commits)
      expect(lifecycle.errors).toEqual([])
      expect(current.getSnapshot().value).toBe("working")
      expect(current.getSnapshot().status).toBe(
        operation === "stop" ? "stopped" : "active",
      )
      expect(approvals).toEqual(
        operation === "restore"
          ? [{ id: "request", input: { attempt: 1 } }]
          : [],
      )
      expect(lifecycle.starts.map(({ input }) => input)).toEqual(
        operation === "stop"
          ? [{ attempt: 1 }]
          : [{ attempt: 1 }, { attempt: operation === "reenter" ? 2 : 1 }],
      )
      expect(lifecycle.starts.map(({ signal }) => signal.aborted)).toEqual(
        operation === "stop" ? [true] : [true, false],
      )

      if (operation === "stop") {
        const stopped = current.getPersistedSnapshot()

        stoppedCaptures.push(stopped)
        current = restoreActor(machine, {
          snapshot: stopped,
          restore: { context: decodeGeneration },
        }).start()
      } else {
        requests[1]!.resolve("current")
        await requests[1]!.promise
      }

      const result = operation === "stop" ? "" : "current"

      expect(stoppedCaptures.map((snapshot) => snapshot.invocations)).toEqual(
        operation === "stop" ? [[]] : [],
      )
      expect(current.getSnapshot().status).toBe(
        operation === "stop" ? "stopped" : "done",
      )
      expect(current.getSnapshot().context).toEqual({ result, commits })
      expect(current.getSnapshot().output).toBe(
        operation === "stop" ? undefined : result,
      )
      expect(lifecycle.starts.map(({ signal }) => signal.aborted)).toEqual(
        operation === "stop" ? [true] : [true, true],
      )
    } finally {
      original.stop()
      current.stop()
    }
  },
)

it.each(["resolve", "reject"] as const)(
  "%s delivered before checkpoint resumes terminal execution without replay",
  async (settle) => {
    const { machine, requests, lifecycle } = generationFixture()
    const original = createActor(machine).start()
    const failure = new Error("current producer")

    if (settle === "resolve") requests[0]!.resolve("accepted")
    else requests[0]!.reject(failure)
    await requests[0]!.promise.catch(() => undefined)
    const checkpoint = original.getPersistedSnapshot()
    const restored = restoreActor(machine, {
      snapshot: checkpoint,
      restore: { context: decodeGeneration },
    }).start()

    try {
      const result = settle === "resolve" ? "accepted" : "handled-error"

      expect(checkpoint.invocations).toEqual([])
      expect(restored.getSnapshot().status).toBe("done")
      expect(restored.getSnapshot().context).toEqual({ result, commits: 1 })
      expect(restored.getSnapshot().output).toBe(result)
      expect(lifecycle.entries).toBe(1)
      expect(lifecycle.inputMaps).toBe(1)
      expect(lifecycle.starts.map(({ input }) => input)).toEqual([
        { attempt: 1 },
      ])
      expect(lifecycle.errors).toEqual(settle === "resolve" ? [] : [failure])
    } finally {
      original.stop()
      restored.stop()
    }
  },
)

it("restarts a nested pending callback with captured input while its child timer remains paused", () => {
  const clock = new ScheduleClock()
  const endpoints: ((event: { type: "FINISH" }) => void)[] = []
  const inputs: string[] = []
  let parentEntries = 0
  let childEntries = 0
  let inputMaps = 0
  let disposals = 0
  const child = setup({
    types: {} as { context: { count: number }; events: { type: "FINISH" } },
    actors: {
      stream: fromCallback<{ type: "FINISH" }, string>(
        ({ input, sendBack }) => {
          inputs.push(input)
          endpoints.push(sendBack)

          return () => {
            disposals++
          }
        },
      ),
    },
  }).createMachine({
    id: "recovery-child",
    version: "1",
    context: { count: 0 },
    entry: () => {
      childEntries++
    },
    initial: "waiting",
    states: {
      waiting: {
        invoke: {
          id: "stream",
          src: "stream",
          input: () => {
            inputMaps++

            return "captured-work"
          },
        },
        after: { 20: "timedOut" },
        on: {
          FINISH: {
            target: "finished",
            actions: assign(({ context }) => ({ count: context.count + 1 })),
          },
        },
      },
      finished: { type: "final" },
      timedOut: { type: "final" },
    },
  })
  const parent = setup({
    types: {} as { context: { count: number } },
    actors: { child },
  }).createMachine({
    id: "recovery-parent",
    version: "1",
    context: { count: 0 },
    entry: () => {
      parentEntries++
    },
    initial: "running",
    states: {
      running: { invoke: { id: "nested", src: "child", onDone: "done" } },
      done: { type: "final" },
    },
  })
  const original = createActor(parent, { clock }).start()

  clock.advance(5)
  const checkpoint = original.getPersistedSnapshot()
  const savedTimer = checkpoint.invocations[0]?.snapshot?.timers[0]

  expect(savedTimer?.remaining).toBe(15)
  original.stop()
  expect(disposals).toBe(1)

  clock.advance(100)
  const restored = restoreActor(parent, {
    snapshot: checkpoint,
    clock,
    restore: {
      context: decodeCount,
      childContext: decodeCount,
      restartInvocations: (invocation) =>
        invocation.path.join("/") === "nested/stream",
    },
  }).start()

  expect(inputs).toEqual(["captured-work", "captured-work"])
  expect(inputMaps).toBe(1)
  expect(parentEntries).toBe(1)
  expect(childEntries).toBe(1)
  endpoints[0]?.({ type: "FINISH" })
  expect(restored.getSnapshot().value).toBe("running")
  expect(
    restored.getPersistedSnapshot().invocations[0]?.snapshot?.state.active,
  ).toContain("recovery-child.waiting")
  clock.advance(14)
  expect(restored.getSnapshot().value).toBe("running")
  clock.advance(1)
  expect(restored.getSnapshot().status).toBe("done")
  expect(restored.getSnapshot().value).toBe("done")
  expect(disposals).toBe(2)
  endpoints[1]?.({ type: "FINISH" })
  expect(restored.getSnapshot().status).toBe("done")
  expect(restored.getSnapshot().context.count).toBe(0)
})

it("rejects an asynchronous nested context decoder before restarting pending work", () => {
  let starts = 0
  let disposals = 0
  const stream = fromCallback<never>(() => {
    starts++

    return () => {
      disposals++
    }
  })
  const child = setup({
    types: {} as { context: { count: number } },
    actors: { stream },
  }).createMachine({
    id: "async-decoder-child",
    version: "1",
    context: { count: 0 },
    initial: "waiting",
    states: {
      waiting: { invoke: { id: "work", src: "stream" } },
    },
  })
  const parent = setup({
    types: {} as { context: { count: number } },
    actors: { child },
  }).createMachine({
    id: "async-decoder-parent",
    version: "1",
    context: { count: 0 },
    initial: "running",
    states: {
      running: { invoke: { id: "nested", src: "child" } },
    },
  })
  const original = createActor(parent).start()
  const checkpoint = original.getPersistedSnapshot()

  original.stop()
  expect(starts).toBe(1)
  expect(disposals).toBe(1)

  expect(() =>
    restoreActor(parent, {
      snapshot: checkpoint,
      restore: {
        context: decodeCount,
        childContext: () => Promise.resolve({ count: 7 }),
        restartInvocations: () => true,
      },
    }),
  ).toThrow(/synchronous execution/)
  expect(starts).toBe(1)
  expect(disposals).toBe(1)
})

it("commits queued internal events before a subscriber checkpoint without replay on restore", () => {
  let entries = 0
  let actionRuns = 0
  const settledEvent = { type: "SETTLE" } as const
  const observedEvents: unknown[] = []
  const machine = setup({
    types: {} as {
      context: { count: number }
      events: { type: "BEGIN" } | { type: "SETTLE" }
    },
  }).createMachine({
    id: "queued-checkpoint",
    version: "1",
    context: { count: 0 },
    initial: "ready",
    states: {
      ready: {
        entry: () => {
          entries++
        },
        on: {
          BEGIN: {
            target: "settled",
            actions: [
              () => {
                actionRuns++
              },
              assign(({ context }) => ({ count: context.count + 1 })),
              raise(settledEvent),
            ],
          },
        },
      },
      settled: {
        entry: assign(({ context }) => ({ count: context.count + 10 })),
        always: {
          target: "complete",
          actions: assign(({ context }) => ({ count: context.count + 100 })),
        },
      },
      complete: {
        on: {
          SETTLE: {
            actions: [
              ({ event }) => {
                observedEvents.push(event)
              },
              assign(({ context }) => ({ count: context.count + 1000 })),
            ],
          },
        },
      },
    },
  })
  const actor = createActor(machine).start()
  const checkpoints: PersistedSnapshot[] = []
  const observed: unknown[] = []

  actor.subscribe((snapshot) => {
    observed.push(snapshot.value)
    checkpoints.push(actor.getPersistedSnapshot())
  })
  actor.send({ type: "BEGIN" })

  expect(actor.getSnapshot().value).toBe("complete")
  expect(actor.getSnapshot().context.count).toBe(1111)
  expect(actionRuns).toBe(1)
  expect(entries).toBe(1)
  expect(observed).toEqual(["ready", "complete"])
  expect(observedEvents).toEqual([settledEvent])
  expect(observedEvents[0]).toBe(settledEvent)
  expect(checkpoints[1]?.state.active).toEqual([
    "queued-checkpoint",
    "queued-checkpoint.complete",
  ])
  expect(checkpoints[1]?.state.context).toEqual({ count: 1111 })

  const restored = restoreActor(machine, {
    snapshot: checkpoints[1],
    restore: { context: decodeCount },
  }).start()

  expect(restored.getSnapshot().value).toBe("complete")
  expect(restored.getSnapshot().context.count).toBe(1111)
  expect(actionRuns).toBe(1)
  expect(entries).toBe(1)
  actor.stop()
  restored.stop()
})

it("rejects a checkpoint attempted inside a timer-fire inspection gap", () => {
  const clock = new ScheduleClock()
  const errors: unknown[] = []
  const settled: PersistedSnapshot[] = []
  let checkpoint: (() => unknown) | undefined
  const machine = setup({
    types: {} as { context: { count: number } },
  }).createMachine({
    id: "timer-inspection-gap",
    version: "1",
    context: { count: 0 },
    initial: "waiting",
    states: {
      waiting: { after: { 5: "elapsed" } },
      elapsed: {},
    },
  })
  const actor = createActor(machine, {
    clock,
    inspect: (event) => {
      if (event.type !== "timer-fire") return

      try {
        checkpoint?.()
      } catch (error) {
        errors.push(error)
      }
    },
  })

  checkpoint = () => actor.getPersistedSnapshot()
  actor.subscribe((snapshot) => {
    if (snapshot.matches("elapsed")) settled.push(actor.getPersistedSnapshot())
  })
  actor.start()
  clock.advance(5)

  expect(errors).toHaveLength(1)
  expect(errors[0]).toBeInstanceOf(Error)
  expect(String(errors[0])).toMatch(/quiescent/)
  expect(actor.getSnapshot().value).toBe("elapsed")
  expect(actor.getPersistedSnapshot().state.active).toContain(
    "timer-inspection-gap.elapsed",
  )
  expect(settled[0]?.state.active).toContain("timer-inspection-gap.elapsed")
  actor.stop()
})

it("rejects a checkpoint attempted inside promise-settle inspection before delivery", async () => {
  const request = deferred<string>()
  const errors: unknown[] = []
  const settled: PersistedSnapshot[] = []
  let checkpoint: (() => unknown) | undefined
  const machine = setup({
    types: {} as { context: { result: string } },
    actors: { request: fromPromise<string, void>(() => request.promise) },
  }).createMachine({
    id: "promise-inspection-gap",
    version: "1",
    context: { result: "" },
    initial: "waiting",
    states: {
      waiting: {
        invoke: {
          src: "request",
          onDone: {
            target: "settled",
            actions: assign(({ event }) => ({ result: event.output })),
          },
        },
      },
      settled: {},
    },
  })
  const actor = createActor(machine, {
    inspect: (event) => {
      if (event.type !== "service-settle") return

      try {
        checkpoint?.()
      } catch (error) {
        errors.push(error)
      }
    },
  })

  checkpoint = () => actor.getPersistedSnapshot()
  actor.subscribe((snapshot) => {
    if (snapshot.matches("settled")) settled.push(actor.getPersistedSnapshot())
  })
  actor.start()
  request.resolve("done")
  await request.promise

  expect(errors).toHaveLength(1)
  expect(String(errors[0])).toMatch(/quiescent/)
  expect(actor.getSnapshot().value).toBe("settled")
  expect(actor.getSnapshot().context.result).toBe("done")
  expect(actor.getPersistedSnapshot().state.active).toContain(
    "promise-inspection-gap.settled",
  )
  expect(settled[0]?.state.context).toEqual({ result: "done" })
  actor.stop()
})

it("rejects a checkpoint when a nested child has completed but parent delivery is pending", () => {
  const clock = new ScheduleClock()
  const errors: unknown[] = []
  const settled: PersistedSnapshot[] = []
  let checkpoint: (() => unknown) | undefined
  const child = setup({
    types: {} as { context: { count: number }; output: string },
  }).createMachine({
    id: "settled-child",
    version: "1",
    context: { count: 3 },
    initial: "waiting",
    output: "child-output",
    states: {
      waiting: { after: { 5: "complete" } },
      complete: { type: "final" },
    },
  })
  const parent = setup({
    types: {} as { context: { result: string } },
    actors: { child },
  }).createMachine({
    id: "child-inspection-gap",
    version: "1",
    context: { result: "" },
    initial: "waiting",
    states: {
      waiting: {
        invoke: {
          id: "nested",
          src: "child",
          onDone: {
            target: "settled",
            actions: assign(({ event }) => ({ result: event.output })),
          },
        },
      },
      settled: {},
    },
  })
  const actor = createActor(parent, {
    clock,
    inspect: (event) => {
      if (event.type !== "service-settle") return

      try {
        checkpoint?.()
      } catch (error) {
        errors.push(error)
      }
    },
  })

  checkpoint = () => actor.getPersistedSnapshot()
  actor.subscribe((snapshot) => {
    if (snapshot.matches("settled")) settled.push(actor.getPersistedSnapshot())
  })
  actor.start()
  clock.advance(5)

  expect(errors).toHaveLength(1)
  expect(String(errors[0])).toMatch(/quiescent/)
  expect(actor.getSnapshot().value).toBe("settled")
  expect(actor.getSnapshot().context.result).toBe("child-output")
  expect(settled[0]?.state.context).toEqual({ result: "child-output" })
  expect(settled[0]?.invocations).toEqual([])
  actor.stop()
})

it("rejects a checkpoint inside callback service-error inspection before error delivery", () => {
  let report: ((error: unknown) => void) | undefined
  let checkpoint: (() => unknown) | undefined
  const errors: unknown[] = []
  const source = fromCallback<never>(({ sendError }) => {
    report = sendError

    return () => undefined
  })
  const machine = setup({
    types: {} as { context: { attempts: number } },
    actors: { source },
  }).createMachine({
    id: "callback-error-inspection-gap",
    version: "1",
    context: { attempts: 0 },
    initial: "waiting",
    states: {
      waiting: {
        invoke: {
          src: "source",
          onError: "failed",
        },
      },
      failed: {},
    },
  })
  const actor = createActor(machine, {
    inspect: (event) => {
      if (event.type !== "service-error") return

      try {
        checkpoint?.()
      } catch (error) {
        errors.push(error)
      }
    },
  })

  checkpoint = () => actor.getPersistedSnapshot()
  actor.start()
  report?.(new Error("controlled stream failure"))

  expect(errors).toHaveLength(1)
  expect(String(errors[0])).toMatch(/quiescent/)
  expect(actor.getSnapshot().value).toBe("failed")
  expect(actor.getSnapshot().status).toBe("active")
  actor.stop()
})

it("rejects a promise-returning disposer synchronously and still closes sibling scopes", () => {
  const { reports, reportError } = captureReports()

  const cleaned: string[] = []
  const callback = fromCallback<never>(() => () => Promise.resolve())
  const companion = fromCallback<never>(() => () => {
    cleaned.push("companion")
  })
  const machine = setup({
    actors: { callback, companion },
  }).createMachine({
    initial: "active",
    states: {
      active: {
        type: "parallel",
        states: {
          first: {
            initial: "watching",
            states: {
              watching: {
                invoke: {
                  src: "callback",
                  onError: "failed",
                },
              },
              failed: {},
            },
          },
          second: {
            initial: "watching",
            states: {
              watching: { invoke: { src: "companion" } },
            },
          },
        },
      },
    },
  })
  const actor = createActor(machine, { reportError }).start()

  actor.stop()

  expect(actor.getSnapshot().status).toBe("error")
  expect(actor.getSnapshot().error).toBeInstanceOf(TypeError)
  expect(cleaned).toEqual(["companion"])
  actor.stop()
  expect(cleaned).toEqual(["companion"])
  expect(reports).toHaveLength(1)
})
it("reports later async disposer rejection through a controlled host microtask", async () => {
  const { reports, reportError } = captureReports()

  const cleaned: string[] = []
  const rejection = deferred<void>()
  const queuedHostTasks: (() => void)[] = []
  const originalQueueMicrotask = globalThis.queueMicrotask
  const callback = fromCallback<never>(() => () => rejection.promise)
  const companion = fromCallback<never>(() => () => {
    cleaned.push("companion")
  })
  const machine = setup({
    actors: { callback, companion },
  }).createMachine({
    initial: "active",
    states: {
      active: {
        type: "parallel",
        states: {
          first: {
            initial: "watching",
            states: {
              watching: { invoke: { src: "callback" } },
            },
          },
          second: {
            initial: "watching",
            states: {
              watching: { invoke: { src: "companion" } },
            },
          },
        },
      },
    },
  })
  const actor = createActor(machine, { reportError }).start()
  const lateFailure = new Error("late disposer rejection")

  globalThis.queueMicrotask = (hostTask) => {
    queuedHostTasks.push(hostTask)
  }

  try {
    actor.stop()
    expect(actor.getSnapshot().status).toBe("error")
    expect(actor.getSnapshot().error).toBeInstanceOf(TypeError)
    expect(cleaned).toEqual(["companion"])
    rejection.reject(lateFailure)
    await rejection.promise.catch(() => undefined)

    expect(queuedHostTasks).toHaveLength(1)
    let observedHostFailure: unknown

    try {
      queuedHostTasks[0]?.()
    } catch (error) {
      observedHostFailure = error
    }

    expect(observedHostFailure).toBe(lateFailure)
    expect(cleaned).toEqual(["companion"])
  } finally {
    globalThis.queueMicrotask = originalQueueMicrotask
    actor.stop()
  }

  expect(reports).toHaveLength(1)
})

it("continues cleaning sibling scopes after a throwing disposer queues a stale callback", () => {
  const { reports, reportError } = captureReports()

  const cleaned: string[] = []
  let emitDuringCleanup: ((event: { type: "ESCAPE" }) => void) | undefined
  const callback = fromCallback<{ type: "ESCAPE" }>(({ sendBack }) => {
    emitDuringCleanup = sendBack

    return () => {
      cleaned.push("throwing")
      sendBack({ type: "ESCAPE" })

      throw new Error("first disposer failed")
    }
  })
  const companion = fromCallback<never>(() => () => {
    cleaned.push("companion")
  })
  const machine = setup({
    types: {} as { context: { escaped: number }; events: { type: "ESCAPE" } },
    actors: { callback, companion },
  }).createMachine({
    context: { escaped: 0 },
    initial: "active",
    states: {
      active: {
        type: "parallel",
        states: {
          first: {
            initial: "watching",
            states: {
              watching: { invoke: { src: "callback" } },
            },
          },
          second: {
            initial: "watching",
            states: {
              watching: { invoke: { src: "companion" } },
            },
          },
        },
        on: {
          ESCAPE: {
            actions: assign(({ context }) => ({
              escaped: context.escaped + 1,
            })),
          },
        },
      },
    },
  })
  const actor = createActor(machine, { reportError }).start()

  actor.stop()

  expect(cleaned).toEqual(["throwing", "companion"])
  expect(emitDuringCleanup).toBeDefined()
  expect(actor.getSnapshot().status).toBe("error")
  expect(actor.getSnapshot().context.escaped).toBe(0)
  emitDuringCleanup?.({ type: "ESCAPE" })
  expect(actor.getSnapshot().context.escaped).toBe(0)
  actor.stop()
  expect(cleaned).toEqual(["throwing", "companion"])
  expect(reports).toHaveLength(1)
})

it("diagnoses an asynchronous disposer registered after synchronous service failure", () => {
  const { reports, reportError } = captureReports()

  let siblingCleanups = 0
  let failedTransitions = 0
  const machine = setup({
    actors: {
      sibling: fromCallback<never>(() => () => {
        siblingCleanups++
      }),
      failing: fromCallback<never>(({ sendError }) => {
        sendError(new Error("setup failed"))

        return () => Promise.resolve()
      }),
    },
  }).createMachine({
    initial: "working",
    states: {
      working: {
        invoke: [{ src: "sibling" }, { src: "failing", onError: "failed" }],
      },
      failed: {
        entry: () => {
          failedTransitions++
        },
      },
    },
  })
  const actor = createActor(machine, { reportError }).start()

  try {
    expect(actor.getSnapshot().status).toBe("error")
    expect(actor.getSnapshot().error).toBeInstanceOf(TypeError)
    expect(siblingCleanups).toBe(1)
    expect(failedTransitions).toBe(0)
  } finally {
    actor.stop()
  }

  expect(reports).toHaveLength(1)
})

it.each(["error", "stopped"] as const)(
  "restores %s snapshots and terminal subscriber delivery without restarting work",
  (terminal) => {
    const { reports, reportError } = captureReports()

    let report: ((error: unknown) => void) | undefined
    let starts = 0
    let cleanups = 0
    const machine = setup({
      types: {} as { context: { count: number } },
      actors: {
        work: fromCallback<never>(({ sendError }) => {
          starts++
          report = sendError

          return () => {
            cleanups++
          }
        }),
      },
    }).createMachine({
      id: "terminal-subscriber",
      version: "1",
      context: { count: 7 },
      initial: "working",
      states: { working: { invoke: { src: "work" } } },
    })
    const original = createActor(machine, { reportError }).start()

    if (terminal === "error") report?.(new Error("terminal producer"))
    else original.stop()
    const saved = original.getPersistedSnapshot()
    const restored = restoreActor(machine, {
      reportError,
      snapshot: saved,
      restore: { context: decodeCount },
    }).start()
    const notifications: unknown[] = []
    const reexported: PersistedSnapshot[] = []
    const checkpointErrors: unknown[] = []

    restored.subscribe({
      next: (snapshot) => {
        notifications.push([snapshot.status, snapshot.context.count])

        try {
          reexported.push(restored.getPersistedSnapshot())
        } catch (error) {
          checkpointErrors.push(error)
        }
      },
      error: (error) => {
        expect(error).toMatchObject({
          name: "Error",
          message: "terminal producer",
        })
        notifications.push("error")
      },
      complete: () => notifications.push("complete"),
    })
    restored.start().start()
    report?.(new Error("obsolete producer"))

    try {
      expect(notifications).toEqual([
        [terminal, 7],
        terminal === "error" ? "error" : "complete",
      ])
      expect(checkpointErrors).toEqual([])
      expect(reexported).toEqual([saved])
      expect(starts).toBe(1)
      expect(cleanups).toBe(1)
      expect(restored.getSnapshot().status).toBe(terminal)
    } finally {
      original.stop()
      restored.stop()
    }

    expect(reports).toHaveLength(terminal === "error" ? 1 : 0)
  },
)

it("reports a late registered disposer failure without reviving a synchronously stopped actor", () => {
  const failure = new Error("late registered cleanup")
  const queuedHostTasks: (() => void)[] = []
  const originalQueueMicrotask = globalThis.queueMicrotask
  let stop: (() => void) | undefined
  let cleanups = 0
  let completions = 0
  const machine = setup({
    actors: {
      work: fromCallback<never>(() => {
        stop?.()

        return () => {
          cleanups++

          throw failure
        }
      }),
    },
  }).createMachine({
    initial: "working",
    states: { working: { invoke: { src: "work" } } },
  })
  const actor = createActor(machine)

  stop = () => {
    actor.stop()
  }

  actor.subscribe({
    complete: () => {
      completions++
    },
  })
  globalThis.queueMicrotask = (hostTask) => {
    queuedHostTasks.push(hostTask)
  }

  try {
    actor.start()
    expect(actor.getSnapshot().status).toBe("stopped")
    expect(cleanups).toBe(1)
    expect(completions).toBe(1)
    expect(queuedHostTasks).toHaveLength(1)
    let observed: unknown

    try {
      queuedHostTasks[0]!()
    } catch (error) {
      observed = error
    }

    expect(observed).toBe(failure)
    actor.stop().start()
    expect(cleanups).toBe(1)
    expect(completions).toBe(1)
  } finally {
    globalThis.queueMicrotask = originalQueueMicrotask
    actor.stop()
  }
})

it("reports remaining cleanup failures while preserving the first error and closing every scope", () => {
  const first = new Error("first cleanup")
  const second = new Error("second cleanup")
  const cleaned: string[] = []
  const errors: unknown[] = []
  const queuedHostTasks: (() => void)[] = []
  const originalQueueMicrotask = globalThis.queueMicrotask
  const machine = setup({
    actors: {
      first: fromCallback<never>(() => () => {
        cleaned.push("first")

        throw first
      }),
      second: fromCallback<never>(() => () => {
        cleaned.push("second")

        throw second
      }),
      third: fromCallback<never>(() => () => {
        cleaned.push("third")
      }),
    },
  }).createMachine({
    initial: "working",
    states: {
      working: {
        invoke: [{ src: "first" }, { src: "second" }, { src: "third" }],
      },
    },
  })
  const actor = createActor(machine).start()

  actor.subscribe({
    error: (error) => {
      errors.push(error)
    },
  })
  globalThis.queueMicrotask = (hostTask) => {
    queuedHostTasks.push(hostTask)
  }

  try {
    actor.stop()
    expect(actor.getSnapshot().status).toBe("error")
    expect(actor.getSnapshot().error).toBe(first)
    expect(errors).toEqual([first])
    expect(cleaned).toEqual(["first", "second", "third"])
    expect(queuedHostTasks).toHaveLength(1)
    let observed: unknown

    try {
      queuedHostTasks[0]!()
    } catch (error) {
      observed = error
    }

    expect(observed).toBe(second)
    actor.stop()
    expect(cleaned).toEqual(["first", "second", "third"])
  } finally {
    globalThis.queueMicrotask = originalQueueMicrotask
    actor.stop()
  }
})

const startupSchedules = (["created", "started"] as const).flatMap((phase) =>
  (["initial", "restored"] as const).map((mode) => ({ phase, mode })),
)

it.each(startupSchedules)(
  "$mode start inspection / $phase cannot checkpoint resources before startup commits",
  ({ phase, mode }) => {
    const { machine, lifecycle } = generationFixture()
    const errors: unknown[] = []
    let saved: PersistedSnapshot | undefined
    let readCheckpoint: () => PersistedSnapshot
    const inspect = ({ type }: { readonly type: string }) => {
      if (type !== phase) return

      try {
        readCheckpoint()
      } catch (error) {
        errors.push(error)
      }
    }

    if (mode === "restored") {
      const original = createActor(machine).start()

      saved = original.getPersistedSnapshot()
      original.stop()
    }

    const actor = saved
      ? restoreActor(machine, {
          snapshot: saved,
          restore: {
            context: decodeGeneration,
            restartInvocations: () => true,
          },
          inspect,
        })
      : createActor(machine, { inspect })

    readCheckpoint = () => actor.getPersistedSnapshot()

    try {
      actor.start()
      expect(errors).toHaveLength(1)
      expect(String(errors[0])).toMatch(/quiescent/)
      expect(
        actor
          .getPersistedSnapshot()
          .invocations.map(({ id, input }) => ({ id, input })),
      ).toEqual([{ id: "request", input: { attempt: 1 } }])
      expect(lifecycle.entries).toBe(1)
      expect(lifecycle.inputMaps).toBe(1)
      expect(lifecycle.starts.map(({ input }) => input)).toEqual(
        mode === "initial"
          ? [{ attempt: 1 }]
          : [{ attempt: 1 }, { attempt: 1 }],
      )
    } finally {
      actor.stop()
    }
  },
)
