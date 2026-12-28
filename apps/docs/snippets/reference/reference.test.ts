import {
  assign,
  createActor,
  createMachine,
  emit,
  initialTransition,
  parseGraph,
  setup,
  transition,
  waitFor,
  fromPromise,
  restoreActor,
} from "@relayweave/statecharts"
import type { Clock } from "@relayweave/statecharts"
import {
  checkMachine,
  defineCheck,
  defineScenario,
  formatVerificationReport,
  parseVerificationReport,
  recordScenario,
  replayCheck,
  serviceCases,
} from "@relayweave/statecharts/verification"
import { expect, test } from "vitest"

import type { UnhandledActorError } from "@relayweave/statecharts"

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

const toggle = createMachine({
  id: "toggle",
  initial: "off",
  states: {
    off: { on: { FLIP: "on" } },
    on: {
      initial: "dim",
      states: { dim: {}, bright: {} },
      on: { FLIP: "off" },
    },
  },
})

function manualClock(): Clock & { fire(): void } {
  const tasks: (() => void)[] = []

  return {
    setTimeout(callback) {
      tasks.push(callback)

      return tasks.length
    },
    clearTimeout() {},
    fire() {
      for (const task of tasks.splice(0)) task()
    },
  }
}

test("compiler errors name the offending path", () => {
  expect(() =>
    createMachine({
      id: "m",
      initial: "a",
      states: { a: { bogus: 1 } },
    } as never),
  ).toThrow(new TypeError("machine.states.a.bogus: unsupported field"))
  expect(() =>
    createMachine({
      id: "m",
      initial: "a",
      states: { a: { context: {} } },
    } as never),
  ).toThrow("machine.states.a.context: context belongs to the machine root")
  expect(() =>
    createMachine({
      id: "m",
      initial: "a",
      states: { a: { on: { "EV*": "a" } } },
    } as never),
  ).toThrow("only exact events and full wildcard are supported")
  expect(() =>
    createMachine({
      id: "m",
      initial: "a",
      states: { a: { type: "final", on: { X: "a" } } },
    } as never),
  ).toThrow("final states cannot handle events or own services/timers")
})

test("setup rejects invalid event maps and extend keys", () => {
  expect(() => setup({ events: {} } as never)).toThrow(
    "setup.events: expected a nonempty event descriptor map",
  )
  expect(() => setup({ actions: {} }).extend({ actors: {} } as never)).toThrow(
    "setup.extend.actors: unsupported implementation field",
  )
})

test("matches accepts dotted paths and ancestor keys", () => {
  const actor = createActor(toggle).start()

  actor.send({ type: "FLIP" })
  const snapshot = actor.getSnapshot()

  expect(snapshot.value).toEqual({ on: "dim" })
  expect(snapshot.matches("on")).toBe(true)
  expect(snapshot.matches("on.dim")).toBe(true)
  expect(snapshot.matches({ on: "dim" })).toBe(true)
  expect(snapshot.matches("off")).toBe(false)
  expect(snapshot.active).toEqual(["toggle", "toggle.on", "toggle.on.dim"])
  actor.stop()
})

test("transition and initialTransition plan effects without running them", () => {
  let ran = 0
  const effectful = createMachine(
    {
      id: "effectful",
      initial: "a",
      states: {
        a: {
          entry: "hello",
          invoke: { src: fromPromise(() => 1) },
          on: { GO: { target: "b", actions: emit({ type: "SENT" }) } },
        },
        b: {},
      },
    } as never,
    {
      actions: {
        hello: () => {
          ran++
        },
      },
    } as never,
  )
  const [initial, initialEffects] = initialTransition(effectful as never)
  const [next, effects] = transition(effectful as never, initial, {
    type: "GO",
  } as never)
  const [same, none] = transition(effectful as never, next, {
    type: "UNKNOWN",
  } as never)

  expect(initialEffects.map((effect) => effect.type)).toEqual([
    "action",
    "start",
  ])
  expect(effects.map((effect) => effect.type)).toEqual(["exit", "emit"])
  expect(next.value).toBe("b")
  expect(none).toEqual([])
  expect(same.value).toBe("b")
  expect(ran).toBe(0)
  expect(() => transition(toggle, {} as never, { type: "FLIP" })).toThrow(
    "snapshot: expected a snapshot produced by this machine",
  )
})

test("send rejects non-events and is ignored once stopped", () => {
  const actor = createActor(toggle).start()

  expect(() => actor.send({} as never)).toThrow(
    new TypeError("event: expected an object with a string type"),
  )
  actor.stop()
  actor.send({ type: "FLIP" })
  expect(actor.getSnapshot().status).toBe("stopped")
  expect(actor.getSnapshot().value).toBe("off")
})

test("an unhandled service rejection fails the actor", async () => {
  const failing = createMachine({
    id: "failing",
    initial: "run",
    states: {
      run: {
        invoke: {
          src: fromPromise(() => Promise.reject(new Error("boom"))),
        },
      },
    },
  })
  const actor = createActor(failing).start()
  const snapshot = await waitFor(actor, (value) => value.status === "error")

  expect(snapshot.error).toEqual(new Error("boom"))
})

test("waitFor reports timeout, bad timeout and termination", async () => {
  const clock = manualClock()
  const actor = createActor(toggle).start()
  const pending = waitFor(actor, (value) => value.matches("never"), {
    timeout: 50,
    clock,
  })

  clock.fire()
  await expect(pending).rejects.toThrow("Timeout of 50 ms exceeded")
  await expect(waitFor(actor, () => false, { timeout: -1 })).rejects.toThrow(
    new RangeError(
      "waitFor.timeout: expected non-negative milliseconds or Infinity",
    ),
  )
  const terminated = waitFor(actor, () => false)

  actor.stop()
  await expect(terminated).rejects.toThrow(
    "Actor terminated without satisfying predicate",
  )
})

test("checkpoint errors and restore consent", () => {
  const unversioned = createActor(toggle).start()

  expect(() => unversioned.getPersistedSnapshot()).toThrow(
    "machine.version: execution persistence requires an explicit machine version",
  )
  unversioned.stop()

  const simulated = createActor(toggle, { effects: false })

  expect(() => simulated.getPersistedSnapshot()).toThrow(
    "getPersistedSnapshot: checkpoint a started, quiescent actor",
  )
  simulated.start()
  expect(() => simulated.getPersistedSnapshot()).toThrow(
    "simulation actors cannot produce executable checkpoints",
  )

  const versioned = createMachine({
    id: "versioned",
    version: "1",
    initial: "a",
    states: {
      a: {
        invoke: { id: "load", src: fromPromise(() => new Promise(() => {})) },
      },
    },
  })
  const actor = createActor(versioned).start()
  const saved = actor.getPersistedSnapshot()

  expect(saved.version).toBe(1)
  expect(saved.machine.id).toBe("versioned")
  expect(saved.machine.version).toBe("1")
  expect(saved.invocations).toMatchObject([
    { id: "load", ownerId: "versioned.a", logicType: "promise" },
  ])
  actor.stop()
  expect(() =>
    restoreActor(versioned, {
      snapshot: saved,
      restore: { context: (value) => value as Record<string, never> },
    }),
  ).toThrow("requires explicit restart approval")
  expect(() =>
    restoreActor(versioned, {
      snapshot: { ...saved, version: 2 },
      restore: {
        context: (value) => value as Record<string, never>,
        restartInvocations: () => true,
      },
    }),
  ).toThrow("snapshot.version: expected execution checkpoint version 1")
})

test("parseGraph rejects graph version 1", () => {
  expect(
    parseGraph(JSON.parse(JSON.stringify(toggle.getGraph()))).version,
  ).toBe(2)
  expect(() => parseGraph({ ...toggle.getGraph(), version: 1 })).toThrow(
    "graph.version: expected protocol version 2",
  )
})

test("verification validates its inputs and reports undeclared services", async () => {
  const promise = fromPromise(() => Promise.resolve(1))

  expect(() =>
    serviceCases(promise, { emit: [{ type: "X" }] } as never),
  ).toThrow(
    "serviceCases: promise sources accept resolve/reject cases, not stream events",
  )
  expect(() =>
    defineCheck(toggle, {
      name: "empty",
      events: [],
      invariants: {},
      bounds: { depth: 1, executions: 1 },
    }),
  ).toThrow("check.invariants: declare at least one requirement")

  const serviced = createMachine({
    id: "serviced",
    initial: "run",
    states: { run: { invoke: { src: promise } } },
  })
  const report = await checkMachine(serviced, {
    name: "undeclared",
    events: [],
    invariants: { always: () => true },
    bounds: { depth: 1, executions: 5 },
  })

  expect(report.status).toBe("incomplete")
  expect(report.reason).toContain("declare serviceCases for every invoked")

  const exhausted = await checkMachine(toggle, {
    name: "budget",
    events: [{ type: "FLIP" }],
    invariants: { alive: (snapshot) => snapshot.status === "active" },
    bounds: { depth: 3, executions: 2 },
  })

  expect(exhausted.status).toBe("incomplete")
  expect(exhausted.reason).toBe(
    "Execution budget exhausted before all declared paths were checked",
  )
})

test("provide returns a different machine and the id defaults to machine", () => {
  const named = createMachine({ initial: "a", states: { a: {} } } as never)
  const provided = toggle.provide({})

  expect(named.id).toBe("machine")
  expect(provided).not.toBe(toggle)
  expect(provided.config).toBe(toggle.config)
  expect(() =>
    transition(provided, createActor(toggle).getSnapshot(), {
      type: "FLIP",
    }),
  ).toThrow("snapshot: expected a snapshot produced by this machine")
})

test("a static context that cannot be cloned is rejected when the machine is created", () => {
  expect(() =>
    createMachine({
      id: "m",
      context: { run: () => 1 },
      initial: "a",
      states: { a: {} },
    } as never),
  ).toThrow(
    "machine.context.run: is a function, which cannot be cloned. Static context is cloned with structuredClone for every actor; use a context factory instead: context: () => ({ ... })",
  )
})

test("a self-target exits and re-enters only with reenter", () => {
  const log: string[] = []
  const machine = createMachine(
    {
      id: "m",
      initial: "a",
      states: {
        a: {
          entry: "in",
          exit: "out",
          on: { KEEP: "a", AGAIN: { target: "a", reenter: true }, STAY: {} },
        },
      },
    } as never,
    {
      actions: { in: () => log.push("in"), out: () => log.push("out") },
    } as never,
  )
  const actor = createActor(machine as never).start()

  actor.send({ type: "KEEP" } as never)
  expect(log).toEqual(["in"])
  actor.send({ type: "AGAIN" } as never)
  expect(log).toEqual(["in", "out", "in"])
  actor.stop()
})

test("a parallel root completes when every region is final", () => {
  const machine = createMachine({
    id: "p",
    type: "parallel",
    states: {
      left: {
        initial: "a",
        states: { a: { on: { L: "done" } }, done: { type: "final" } },
      },
      right: {
        initial: "a",
        states: { a: { on: { R: "done" } }, done: { type: "final" } },
      },
    },
  } as never)
  const actor = createActor(machine as never).start()

  actor.send({ type: "L" } as never)
  expect(actor.getSnapshot().status).toBe("active")
  actor.send({ type: "R" } as never)
  expect(actor.getSnapshot().status).toBe("done")
})

test("action order is exit, transition actions, entry; forbidden hides ancestors", () => {
  const log: string[] = []

  const record = (name: string) => () => {
    log.push(name)
  }

  const machine = createMachine(
    {
      id: "m",
      initial: "a",
      on: { HIDDEN: { actions: "root" } },
      states: {
        a: {
          exit: "exit-a",
          on: { GO: { target: "b", actions: "act" }, HIDDEN: undefined },
        },
        b: { entry: "enter-b" },
      },
    } as never,
    {
      actions: {
        "exit-a": record("exit-a"),
        act: record("act"),
        "enter-b": record("enter-b"),
        root: record("root"),
      },
    } as never,
  )
  const actor = createActor(machine as never).start()

  actor.send({ type: "HIDDEN" } as never)
  expect(log).toEqual([])
  actor.send({ type: "GO" } as never)
  expect(log).toEqual(["exit-a", "act", "enter-b"])
  actor.stop()
})

test("actor lifecycle: events before start are queued; subscribers replay once started", () => {
  const actor = createActor(toggle)
  const seen: unknown[] = []
  const completed: string[] = []

  actor.subscribe({
    next: (snapshot) => seen.push(snapshot.value),
    complete: () => completed.push("complete"),
  })
  actor.send({ type: "FLIP" })
  expect(actor.getSnapshot().value).toBe("off")
  expect(seen).toEqual([])

  actor.start()
  // The initial snapshot is published first, then the queued event is processed.
  expect(seen).toEqual(["off", { on: "dim" }])
  expect(actor.start()).toBe(actor)
  expect(seen).toEqual(["off", { on: "dim" }])

  const late: unknown[] = []

  actor.subscribe((snapshot) => late.push(snapshot.value))
  expect(late).toEqual([{ on: "dim" }])
  actor.stop()
  expect(actor.getSnapshot().status).toBe("stopped")
  expect(completed).toEqual(["complete"])
  expect(actor.start().getSnapshot().status).toBe("stopped")
})

test("actor lifecycle: a queued event is discarded when the actor stops before it starts", () => {
  const actor = createActor(toggle)

  actor.send({ type: "FLIP" })
  actor.stop()
  actor.start()
  expect(actor.getSnapshot().status).toBe("stopped")
  expect(actor.getSnapshot().value).toBe("off")
})

test("an event that changes nothing keeps the snapshot, so identity signals change", () => {
  const actor = createActor(toggle).start()
  const before = actor.getSnapshot()

  actor.send({ type: "UNKNOWN" } as never)
  expect(actor.getSnapshot()).toBe(before)

  actor.send({ type: "FLIP" })

  const after = actor.getSnapshot()

  expect(after).not.toBe(before)
  expect(after.value).toEqual({ on: "dim" })
  expect(after.matches("on.dim")).toBe(true)
  actor.stop()
})

test("a snapshot's value and tags are frozen and shared within one active configuration", () => {
  const machine = createMachine({
    context: { count: 0 },
    initial: "a",
    states: {
      a: { tags: ["busy"], on: { BUMP: { actions: assign({ count: 1 }) } } },
    },
  })
  const actor = createActor(machine).start()
  const first = actor.getSnapshot()

  actor.send({ type: "BUMP" })

  const second = actor.getSnapshot()

  expect(second).not.toBe(first)
  expect(second.value).toBe(first.value)
  expect(second.active).toBe(first.active)
  expect(second.tags).toBe(first.tags)
  expect(second.tags.has("busy")).toBe(true)
  expect(Object.isFrozen(first.value)).toBe(true)
  actor.stop()
})

test("context plain data is frozen at runtime", () => {
  const snapshot = createActor(
    createMachine({ context: { list: [1] as number[] } }),
  ).getSnapshot()

  expect(() => (snapshot.context.list as number[]).push(2)).toThrow(TypeError)
})

test("a throwing action puts the actor in the error status instead of throwing from send", () => {
  const boom = new Error("boom")
  const machine = createMachine(
    {
      id: "m",
      initial: "a",
      states: { a: { on: { GO: { target: "b", actions: "fail" } } }, b: {} },
    } as never,
    {
      actions: {
        fail: () => {
          throw boom
        },
      },
    } as never,
  )
  const actor = createActor(machine as never).start()
  const errors: unknown[] = []

  actor.subscribe({ error: (error) => errors.push(error) })
  expect(() => actor.send({ type: "GO" } as never)).not.toThrow()
  expect(actor.getSnapshot().status).toBe("error")
  expect(actor.getSnapshot().error).toBe(boom)
  expect(actor.getSnapshot().value).toBe("a")
  expect(errors).toEqual([boom])
})

test("a final state completes the actor with its output", () => {
  const machine = createMachine({
    id: "m",
    initial: "a",
    output: ({ context }: { context: { n: number } }) => context.n,
    context: { n: 7 },
    states: { a: { on: { END: "end" } }, end: { type: "final" } },
  } as never)
  const actor = createActor(machine as never).start()
  let completed = false

  actor.subscribe({
    complete: () => {
      completed = true
    },
  })
  actor.send({ type: "END" } as never)
  expect(actor.getSnapshot()).toMatchObject({ status: "done", output: 7 })
  expect(completed).toBe(true)
})

test("effects: false plans without running actions, emits or timers", () => {
  const ran: string[] = []
  const heard: string[] = []
  const clock = manualClock()
  const machine = createMachine(
    {
      id: "m",
      initial: "a",
      states: {
        a: {
          entry: ["note", emit({ type: "HELLO" })],
          after: { 100: "b" },
        },
        b: {},
      },
    } as never,
    { actions: { note: () => ran.push("note") } } as never,
  )
  const quiet = createActor(machine as never, { effects: false, clock })

  quiet.on(
    "HELLO" as never,
    ((event: { type: string }) => heard.push(event.type)) as never,
  )
  quiet.start()
  clock.fire()
  expect(ran).toEqual([])
  expect(heard).toEqual([])
  expect(quiet.getSnapshot().value).toBe("a")

  const live = createActor(machine as never, { clock })

  live.on(
    "HELLO" as never,
    ((event: { type: string }) => heard.push(event.type)) as never,
  )
  live.start()
  expect(ran).toEqual(["note"])
  expect(heard).toEqual(["HELLO"])
  clock.fire()
  expect(live.getSnapshot().value).toBe("b")
})

test("inspection records carry a version, a sequence and typed fields", () => {
  const records: {
    version: number
    sequence: number
    actorId: string
    type: string
    result?: boolean
    detail?: unknown
  }[] = []
  const machine = createMachine(
    {
      id: "m",
      initial: "a",
      states: {
        a: { on: { GO: { target: "b", guard: "ok" }, NO: undefined } },
        b: { type: "final" },
      },
    } as never,
    { guards: { ok: () => true } } as never,
  )
  const actor = createActor(machine as never, {
    inspect: (record) => records.push(record),
  }).start()

  actor.send({ type: "NO" } as never)
  actor.send({ type: "GO" } as never)
  expect(records.map((record) => record.version)).toEqual(records.map(() => 1))
  expect(records.map((record) => record.sequence)).toEqual(
    records.map((_record, index) => index + 1),
  )
  expect(new Set(records.map((record) => record.actorId)).size).toBe(1)
  expect(records.slice(0, 2).map((record) => record.type)).toEqual([
    "created",
    "started",
  ])
  expect(records.find((record) => record.type === "guard")).toMatchObject({
    result: true,
    detail: { guard: "ok" },
  })
  expect(records.find((record) => record.type === "forbidden")).toMatchObject({
    detail: { reason: "explicit forbidden handler" },
  })
  expect(records.at(-2)?.type).toBe("completed")
  expect(records.at(-1)?.type).toBe("snapshot")
})

test("snapshot helpers: history, tags, meta and can()", () => {
  const machine = createMachine({
    id: "m",
    initial: "on",
    states: {
      on: {
        initial: "x",
        on: { OFF: "off" },
        states: {
          x: { on: { NEXT: "y" } },
          y: {},
          h: { type: "history", history: "deep" },
        },
      },
      off: { tags: ["idle"], meta: { label: "Off" }, on: { ON: "on.h" } },
    },
  } as never)
  const actor = createActor(machine as never).start()

  actor.send({ type: "NEXT" } as never)
  actor.send({ type: "OFF" } as never)
  const snapshot = actor.getSnapshot()

  expect(snapshot.history).toEqual({ "m.on.h": ["m.on.y"] })
  expect(snapshot.hasTag("idle")).toBe(true)
  expect(snapshot.tags.has("idle")).toBe(true)
  expect(snapshot.getMeta()).toEqual({ "m.off": { label: "Off" } })
  expect(snapshot.can({ type: "ON" } as never)).toBe(true)
  expect(snapshot.can({ type: "NEXT" } as never)).toBe(false)
  expect(Object.isFrozen(snapshot)).toBe(true)
  actor.send({ type: "ON" } as never)
  expect(actor.getSnapshot().value).toEqual({ on: "y" })
})

test("an event that changes nothing notifies no subscriber and keeps the snapshot", () => {
  const actor = createActor(toggle).start()
  const seen: unknown[] = []

  actor.subscribe((snapshot) => seen.push(snapshot))
  const before = actor.getSnapshot()

  actor.send({ type: "NOPE" } as never)
  expect(seen).toEqual([before])
  expect(actor.getSnapshot()).toBe(before)

  actor.send({ type: "FLIP" })
  expect(seen).toHaveLength(2)
  expect(seen[1]).toBe(actor.getSnapshot())
  actor.stop()
})

test("matches takes a top-level key or a dotted path, not a bare nested key", () => {
  const actor = createActor(toggle).start()

  actor.send({ type: "FLIP" })
  const snapshot = actor.getSnapshot()

  expect(snapshot.matches("dim")).toBe(false)
  expect(snapshot.matches("on.dim")).toBe(true)
  actor.stop()
})

test("shallow history records the active child of the parent", () => {
  const machine = createMachine({
    id: "m",
    initial: "on",
    states: {
      on: {
        initial: "x",
        on: { OFF: "off" },
        states: { x: { on: { NEXT: "y" } }, y: {}, h: { type: "history" } },
      },
      off: {},
    },
  } as never)
  const actor = createActor(machine as never).start()

  actor.send({ type: "NEXT" } as never)
  actor.send({ type: "OFF" } as never)
  expect(actor.getSnapshot().history).toEqual({ "m.on.h": ["m.on.y"] })
  actor.stop()
})

test("child machines inherit the parent's clock and inspect callback", () => {
  const child = createMachine({
    id: "child",
    initial: "wait",
    states: { wait: { after: { 10: "done" } }, done: { type: "final" } },
  } as never)
  const parent = createMachine({
    id: "parent",
    initial: "run",
    states: { run: { invoke: { src: child, onDone: "end" } }, end: {} },
  } as never)
  const clock = manualClock()
  const actors = new Set<string>()
  const actor = createActor(parent as never, {
    clock,
    inspect: (record) => actors.add(record.actorId),
  }).start()

  expect(actors.size).toBe(2)
  clock.fire()
  expect(actor.getSnapshot().value).toBe("end")
})

function timedClock(): Clock & { advance(ms: number): void } {
  let time = 0
  let next = 0
  const tasks = new Map<number, { at: number; run: () => void }>()

  return {
    now: () => time,
    setTimeout(run, delay) {
      tasks.set(++next, { at: time + delay, run })

      return next
    },
    clearTimeout(id) {
      tasks.delete(id as number)
    },
    advance(ms) {
      time += ms

      for (const [id, task] of tasks)
        if (task.at <= time) {
          tasks.delete(id)
          task.run()
        }
    },
  }
}

test("checkpoint format: identity, pending timer, pending invocation", () => {
  const clock = timedClock()
  const machine = createMachine({
    id: "job",
    version: "3",
    initial: "wait",
    states: {
      wait: {
        after: { 1000: "late" },
        invoke: {
          id: "load",
          src: fromPromise(() => new Promise(() => {})),
          input: () => ({ key: 1 }),
        },
      },
      late: {},
    },
  } as never)
  const actor = createActor(machine as never, { clock }).start()

  clock.advance(250)
  const saved = actor.getPersistedSnapshot()

  expect(Object.keys(saved)).toEqual([
    "version",
    "machine",
    "state",
    "invocations",
    "timers",
  ])
  expect(saved.machine).toMatchObject({ id: "job", version: "3" })
  expect(typeof saved.machine.definition).toBe("string")
  expect(saved.state).toEqual({
    context: {},
    active: ["job", "job.wait"],
    history: {},
    completed: [],
    status: "active",
  })
  expect(saved.invocations).toEqual([
    {
      id: "load",
      ownerId: "job.wait",
      src: "promise",
      logicType: "promise",
      input: { key: 1 },
    },
  ])
  expect(saved.timers).toHaveLength(1)
  expect(saved.timers[0]).toMatchObject({ ownerId: "job.wait", remaining: 750 })
  expect(JSON.parse(JSON.stringify(saved))).toEqual(saved)
  actor.stop()
})

test("restore asks permission per pending service, resumes timers and skips entry", () => {
  const clock = timedClock()
  let runs = 0
  let entries = 0
  const machine = createMachine(
    {
      id: "job",
      version: "1",
      context: { count: 1 },
      initial: "wait",
      states: {
        wait: {
          entry: "count",
          after: { 1000: "late" },
          invoke: {
            id: "load",
            src: fromPromise(() => {
              runs++

              return new Promise(() => {})
            }),
            input: () => ({ key: 1 }),
          },
        },
        late: {},
      },
    } as never,
    { actions: { count: () => entries++ } } as never,
  )
  const source = createActor(machine as never, { clock }).start()

  clock.advance(400)
  const saved = JSON.parse(JSON.stringify(source.getPersistedSnapshot()))

  source.stop()
  expect([runs, entries]).toEqual([1, 1])

  const asked: unknown[] = []
  const restoredClock = timedClock()
  const restored = restoreActor(
    machine as never,
    {
      clock: restoredClock,
      snapshot: saved,
      restore: {
        context: (value: unknown) => value as { count: number },
        restartInvocations: (invocation: unknown, context: unknown) => {
          asked.push([invocation, context])

          return true
        },
      },
    } as never,
  )

  expect(asked).toEqual([
    [
      {
        path: ["load"],
        id: "load",
        src: "promise",
        logicType: "promise",
        input: { key: 1 },
      },
      { count: 1 },
    ],
  ])
  expect(runs).toBe(1)
  restored.start()
  expect([runs, entries]).toEqual([2, 1])
  restoredClock.advance(599)
  expect(restored.getSnapshot().value).toBe("wait")
  restoredClock.advance(1)
  expect(restored.getSnapshot().value).toBe("late")
})

test("checkpoint rejects unsafe data and mismatched identity", () => {
  const machine = createMachine({
    id: "job",
    version: "1",
    context: () => ({ when: new Date(0) }),
    initial: "a",
    states: { a: {} },
  } as never)
  const actor = createActor(machine as never).start()

  expect(() => actor.getPersistedSnapshot()).toThrow(
    "snapshot.state.context.when: class instances need application serialization before checkpointing",
  )

  const plain = createMachine({
    id: "job",
    version: "1",
    initial: "a",
    states: { a: {} },
  } as never)
  const saved = createActor(plain as never)
    .start()
    .getPersistedSnapshot()
  const bumped = createMachine({
    id: "job",
    version: "2",
    initial: "a",
    states: { a: {} },
  } as never)

  expect(() =>
    restoreActor(
      bumped as never,
      {
        snapshot: saved,
        restore: { context: (value: unknown) => value },
      } as never,
    ),
  ).toThrow(
    "snapshot.machine: machine id/version/definition mismatch; migrate explicitly before restore",
  )
  expect(() =>
    restoreActor(
      plain as never,
      {
        snapshot: { ...saved, extra: 1 },
        restore: { context: (value: unknown) => value },
      } as never,
    ),
  ).toThrow("snapshot.extra: unsupported field")
  expect(() =>
    restoreActor(
      plain as never,
      {
        snapshot: saved,
        restore: {},
      } as never,
    ),
  ).toThrow("restore.context: expected an application context decoder")
})

test("a failed actor checkpoints its error as tagged data; child machines need childContext", () => {
  const { reports, reportError } = captureReports()

  const failing = createMachine(
    {
      id: "f",
      version: "1",
      initial: "a",
      states: { a: { on: { GO: { actions: "boom" } } } },
    } as never,
    {
      actions: {
        boom: () => {
          throw new TypeError("bad")
        },
      },
    } as never,
  )
  const actor = createActor(failing as never, { reportError }).start()

  actor.send({ type: "GO" } as never)
  expect(actor.getPersistedSnapshot().state).toMatchObject({
    status: "error",
    error: { kind: "exception", name: "TypeError", message: "bad" },
  })

  const child = createMachine({
    id: "child",
    version: "1",
    initial: "x",
    states: { x: {} },
  } as never)
  const parent = createMachine({
    id: "parent",
    version: "1",
    initial: "a",
    states: { a: { invoke: { id: "kid", src: child } } },
  } as never)
  const running = createActor(parent as never, { reportError }).start()
  const saved = running.getPersistedSnapshot()

  expect(saved.invocations[0]).toMatchObject({
    id: "kid",
    src: "child",
    logicType: "machine",
    snapshot: { machine: { id: "child" } },
  })
  expect(() =>
    restoreActor(
      parent as never,
      {
        reportError,
        snapshot: saved,
        restore: { context: (value: unknown) => value },
      } as never,
    ),
  ).toThrow(
    'restore.childContext: child machine ["kid"] requires an application context decoder',
  )
  expect(reports).toHaveLength(1)
})

test("the compiled graph describes nodes and edges as the protocol page says", () => {
  const machine = createMachine(
    {
      id: "m",
      initial: "a",
      states: {
        a: {
          entry: "hi",
          tags: "t",
          invoke: {
            id: "load",
            src: fromPromise(() => 1),
            onDone: "b",
            onError: "b",
          },
          after: { 100: { target: "b", guard: "ok" } },
          always: { target: "b", guard: "ok" },
          on: {
            GO: [{ target: "b", guard: "ok" }, "b"],
            "*": { actions: "x" },
            NOPE: undefined,
          },
        },
        b: { type: "final" },
        h: { type: "history" },
      },
    } as never,
    {
      actions: { hi: () => {}, x: () => {} },
      guards: { ok: () => true },
    } as never,
  )
  const graph = machine.getGraph()
  const edge = (event: string, order = 0) =>
    graph.edges.find((item) => item.event === event && item.order === order)!

  expect(graph).toMatchObject({ version: 2, id: "m" })
  expect(graph.nodes.map((node) => node.id)).toEqual(["m", "m.a", "m.b", "m.h"])
  expect(graph.nodes[0]).toMatchObject({ initial: "a", type: "compound" })
  expect(graph.nodes[0]).not.toHaveProperty("parent")
  expect(graph.nodes[1]).toMatchObject({
    parent: "m",
    tags: ["t"],
    entry: ["hi"],
    invokes: [{ id: "load", src: "promise" }],
  })
  expect(graph.nodes[3]).toMatchObject({ type: "history", history: "shallow" })
  expect(edge("GO", 1)).toMatchObject({ kind: "event" })
  expect(edge("GO", 1)).not.toHaveProperty("guard")
  expect(edge("GO", 0).guard).toBe("ok")
  expect(edge("*")).toMatchObject({ targets: [], actions: ["x"] })
  expect(edge("NOPE")).toMatchObject({ forbidden: true, targets: [] })
  expect(edge("always")).toMatchObject({ kind: "always" })
  expect(edge("relayweave.done.actor.load")).toMatchObject({
    kind: "done",
    invocationId: "load",
  })
  expect(edge("relayweave.error.actor.load")).toMatchObject({ kind: "error" })
  expect(graph.edges.find((item) => item.kind === "after")).toMatchObject({
    delay: 100,
    event: expect.stringMatching(/^relayweave\.after\./),
  })
  expect(parseGraph(JSON.parse(JSON.stringify(graph)))).toEqual(graph)
})

test("parseGraph reports the path of the first invalid field", () => {
  const graph = JSON.parse(JSON.stringify(toggle.getGraph()))

  expect(() => parseGraph({ ...graph, extra: 1 })).toThrow(
    "graph.extra: unsupported field",
  )
  expect(() => parseGraph({ ...graph, nodes: [] })).toThrow(
    "graph.nodes: expected nonempty node array",
  )
  expect(() => parseGraph("nope")).toThrow(TypeError)
})

test("checkMachine explores bounded prefixes and reports a counterexample", async () => {
  let loads = 0
  let actions = 0
  const load = fromPromise(() => {
    loads++

    return Promise.resolve(1)
  })
  const machine = createMachine(
    {
      id: "m",
      initial: "a",
      states: {
        a: { entry: "count", on: { GO: "b" } },
        b: {
          invoke: { id: "load", src: load, onDone: "c", onError: "a" },
          after: { 50: "a" },
        },
        c: {},
      },
    } as never,
    { actions: { count: () => actions++ } } as never,
  )
  const cases = serviceCases(load, { resolve: [1], reject: ["no"] })
  const options = {
    name: "demo",
    events: [{ type: "GO" }],
    services: [cases],
    invariants: {
      neverC: (snapshot: { matches(v: string): boolean }) =>
        !snapshot.matches("c"),
    },
    bounds: { depth: 4, executions: 50 },
  }
  const report = await checkMachine(machine as never, options as never)

  expect(report).toMatchObject({
    version: 1,
    name: "demo",
    status: "violated",
    explored: 5,
    checked: ["neverC"],
    scope: {
      depth: 4,
      executions: 50,
      inputs: 1,
      services: 1,
      timers: true,
      stop: false,
    },
    counterexample: { rule: "neverC", inputIndex: 0 },
  })
  expect(report.counterexample?.frames.map((frame) => frame.step)).toEqual([
    null,
    { type: "event", event: { type: "GO" } },
    { type: "resolve", service: 0, outcome: 0, value: 1 },
  ])
  expect(report.counterexample?.frames.map((frame) => frame.index)).toEqual([
    0, 1, 2,
  ])
  expect(loads).toBe(0)
  expect(actions).toBe(0)
  expect(formatVerificationReport(report as never).split("\n")).toEqual(
    expect.arrayContaining([
      "VIOLATED: demo",
      "Requirement: neverC",
      "Input example: 0",
    ]),
  )
  expect(parseVerificationReport(JSON.stringify(report)).status).toBe(
    "violated",
  )
  expect(() => parseVerificationReport({ ...report, version: 2 })).toThrow(
    "verification.version: expected version 1",
  )

  const replayed = await replayCheck(
    machine as never,
    options as never,
    report.counterexample!.frames.flatMap((frame) =>
      frame.step ? [frame.step] : [],
    ),
  )

  expect(replayed).toEqual(report.counterexample?.frames)
  await expect(
    replayCheck(machine as never, options as never, [], 3),
  ).rejects.toThrow("replay.inputIndex: outside declared input examples")
})

test("a bounded report says so, counts prefixes and formats a header", async () => {
  const report = await checkMachine(toggle, {
    name: "toggle",
    events: [{ type: "FLIP" }],
    invariants: { alive: (snapshot) => snapshot.status === "active" },
    bounds: { depth: 2, executions: 10 },
  })

  expect(report).toMatchObject({
    status: "bounded",
    explored: 3,
    checked: ["alive"],
  })
  expect(
    formatVerificationReport(report).startsWith(
      "NO VIOLATION WITHIN BOUNDS: toggle",
    ),
  ).toBe(true)

  const definition = defineCheck(toggle, {
    name: "toggle",
    events: [{ type: "FLIP" }],
    invariants: { alive: (snapshot) => snapshot.status === "active" },
    bounds: { depth: 2, executions: 10 },
  })

  expect(definition).toMatchObject({
    kind: "relayweave.check.v1",
    name: "toggle",
  })
  expect(await definition.run()).toEqual(report)
})

test("timers are explored on a virtual clock", async () => {
  const machine = createMachine({
    id: "t",
    initial: "wait",
    states: { wait: { after: { 50: "late" } }, late: {} },
  } as never)
  const report = await checkMachine(
    machine as never,
    {
      name: "timer",
      events: [],
      invariants: {
        notLate: (snapshot: { matches(v: string): boolean }) =>
          !snapshot.matches("late"),
      },
      bounds: { depth: 2, executions: 10 },
    } as never,
  )
  const frame = report.counterexample?.frames.at(-1)

  expect(report.status).toBe("violated")
  expect(frame?.step).toEqual({ type: "timer", delay: 50 })
  expect(frame?.time).toBe(50)

  const excluded = await checkMachine(
    machine as never,
    {
      name: "timer",
      events: [],
      invariants: {
        notLate: (snapshot: { matches(v: string): boolean }) =>
          !snapshot.matches("late"),
      },
      bounds: { depth: 2, executions: 10 },
      timers: false,
    } as never,
  )

  expect(excluded.status).toBe("bounded")
  expect(excluded.scope.timers).toBe(false)
})

test("scenarios record frames for an explicit step list", async () => {
  const load = fromPromise(() => Promise.resolve(1))
  const machine = createMachine({
    id: "m",
    initial: "a",
    states: {
      a: { on: { GO: "b" } },
      b: { invoke: { id: "load", src: load, onDone: "c" } },
      c: {},
    },
  } as never)
  const cases = serviceCases(load, { resolve: [1] })
  const options = {
    name: "happy",
    services: [cases],
    steps: [
      { type: "event", event: { type: "GO" } },
      { type: "resolve", service: 0, outcome: 0 },
    ],
  }
  const recording = await recordScenario(machine as never, options as never)

  expect(recording).toMatchObject({
    version: 1,
    name: "happy",
    machineId: "m",
    status: "recorded",
  })
  expect(
    recording.frames.map((frame) => [frame.index, frame.snapshot.value]),
  ).toEqual([
    [0, "a"],
    [1, "b"],
    [2, "c"],
  ])

  const definition = defineScenario(machine as never, options as never)

  expect(definition).toMatchObject({
    kind: "relayweave.scenario.v1",
    name: "happy",
    machine,
  })
  expect(await definition.record()).toEqual(recording)

  const undeclared = await recordScenario(
    machine as never,
    {
      name: "no services",
      steps: [{ type: "event", event: { type: "GO" } }],
    } as never,
  )

  expect(undeclared.status).toBe("failed")
  expect(undeclared.frames).toEqual([])
  expect(undeclared.error).toContain("declare serviceCases for every invoked")
  await expect(
    recordScenario(
      machine as never,
      {
        name: " ",
        steps: [],
      } as never,
    ),
  ).rejects.toThrow("scenario.name: expected a nonempty name")
  await expect(
    recordScenario(
      machine as never,
      {
        name: "x",
        steps: [{ type: "event", event: { type: "relayweave.init" } }],
      } as never,
    ),
  ).rejects.toThrow("scenario.steps[0].event: expected an application event")
})
