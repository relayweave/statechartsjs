import { expect, it } from "vitest"
import {
  UnhandledActorError,
  assign,
  createActor,
  createMachine,
  fromCallback,
  fromPromise,
  setup,
  persistCheckpoints,
  waitFor,
} from "../src/index.js"
import type { Machine } from "../src/index.js"

/**
 * A JavaScript (or provide()-later) user can name implementations that the types would
 * otherwise reject; this is how the runtime check for missing names is reached.
 */
const createUntypedMachine = createMachine as unknown as (
  config: object,
  implementations?: object,
) => Machine

function reports() {
  const received: UnhandledActorError[] = []

  return {
    received,
    reportError: (error: UnhandledActorError) => received.push(error),
  }
}

it("reports an unobserved action failure with machine id, definition path and cause", () => {
  const boom = new Error("action blew up")
  const { received, reportError } = reports()
  const machine = createMachine(
    {
      id: "checkout",
      initial: "idle",
      states: {
        idle: { on: { GO: { target: "busy", actions: "explode" } } },
        busy: {},
      },
    },
    {
      actions: {
        explode: () => {
          throw boom
        },
      },
    },
  )
  const actor = createActor(machine, { reportError }).start()

  actor.subscribe(() => {})
  actor.send({ type: "GO" })

  expect(actor.getSnapshot().status).toBe("error")
  expect(actor.getSnapshot().error).toBe(boom)
  expect(received).toHaveLength(1)
  expect(received[0]).toBeInstanceOf(UnhandledActorError)
  expect(received[0]).toMatchObject({
    machineId: "checkout",
    path: "machine.states.idle.on.GO.actions",
    cause: boom,
  })
  expect(received[0]!.message).toContain("action blew up")
})

it("does not report failures that a subscriber's error callback handles", () => {
  const { received, reportError } = reports()
  const handled: unknown[] = []
  const machine = createMachine(
    {
      id: "observed",
      initial: "a",
      states: { a: { on: { GO: { actions: "explode" } } } },
    },
    {
      actions: {
        explode: () => {
          throw new Error("observed failure")
        },
      },
    },
  )
  const actor = createActor(machine, { reportError }).start()

  actor.subscribe({ error: (error) => handled.push(error) })
  actor.send({ type: "GO" })

  expect(handled).toHaveLength(1)
  expect(received).toEqual([])
})

it("does not report a failure that a pending waitFor rejects with", async () => {
  const { received, reportError } = reports()
  const failure = new Error("waited failure")
  const machine = createMachine(
    {
      id: "waited",
      initial: "a",
      states: { a: { on: { GO: { actions: "explode" } } } },
    },
    {
      actions: {
        explode: () => {
          throw failure
        },
      },
    },
  )
  const actor = createActor(machine, { reportError }).start()
  const pending = waitFor(actor, () => false)

  actor.send({ type: "GO" })

  await expect(pending).rejects.toBe(failure)
  expect(received).toEqual([])
})

it("reports a service failure that no onError transition handles, with the invoke path", async () => {
  const { received, reportError } = reports()
  const failure = new Error("service down")
  const machine = setup({
    actors: {
      load: fromPromise<string>(() => Promise.reject(failure)),
    },
  }).createMachine({
    id: "loader",
    initial: "loading",
    states: { loading: { invoke: { src: "load" } } },
  })
  const actor = createActor(machine, { reportError }).start()

  await Promise.resolve()
  await Promise.resolve()
  expect(actor.getSnapshot().status).toBe("error")
  expect(received).toHaveLength(1)
  expect(received[0]).toMatchObject({
    machineId: "loader",
    path: "machine.states.loading.invoke[0]",
    cause: failure,
  })
})

it("explains mutation of the frozen context and keeps the engine error as cause", () => {
  const { received, reportError } = reports()
  const machine = setup({
    types: {} as {
      context: { items: string[] }
      events: { type: "PUSH" } | { type: "ASSIGN" }
    },
    actions: {
      pushItem: ({ context }) => {
        ;(context.items as string[]).push("b")
      },
    },
  }).createMachine({
    id: "mutator",
    context: { items: ["a"] },
    initial: "a",
    states: {
      a: {
        on: {
          PUSH: { actions: "pushItem" },
          ASSIGN: {
            actions: assign(({ context }) => {
              ;(context.items as string[]).push("b")

              return {}
            }),
          },
        },
      },
    },
  })

  for (const type of ["PUSH", "ASSIGN"] as const) {
    const actor = createActor(machine, { reportError }).start()

    actor.send({ type })
    const error = actor.getSnapshot().error as TypeError

    expect(error).toBeInstanceOf(TypeError)
    expect(error.message).toMatch(/context is frozen/)
    expect(error.message).toMatch(/assign\(\.\.\.\)/)
    expect(error.cause).toBeInstanceOf(TypeError)
  }

  expect(received).toHaveLength(2)
})

it("does not rewrite unrelated TypeErrors thrown by user code", () => {
  const original = new TypeError("x is not a function")
  const machine = createMachine(
    { initial: "a", states: { a: { on: { GO: { actions: "fail" } } } } },
    {
      actions: {
        fail: () => {
          throw original
        },
      },
    },
  )
  const actor = createActor(machine, { reportError: () => {} }).start()

  actor.send({ type: "GO" })
  expect(actor.getSnapshot().error).toBe(original)
})

it("lists every missing implementation when the actor is created", () => {
  const machine = createUntypedMachine({
    id: "incomplete",
    initial: "a",
    entry: "setup",
    states: {
      a: {
        after: { slow: "b" },
        invoke: { src: "fetch" },
        on: { GO: { target: "b", guard: "allowed", actions: ["log"] } },
      },
      b: {},
    },
  })
  let message = ""

  try {
    createActor(machine)
  } catch (error) {
    message = (error as Error).message
  }

  expect(message).toContain('machine "incomplete"')
  expect(message).toContain('action "setup" (machine.entry)')
  expect(message).toContain('guard "allowed" (machine.states.a.on.GO.guard)')
  expect(message).toContain('action "log" (machine.states.a.on.GO.actions)')
  expect(message).toContain('actor "fetch" (machine.states.a.invoke[0].src)')
  expect(message).toContain('delay "slow" (machine.states.a.after.slow)')
  expect(message).toContain("machine.provide")
  // Providing everything makes the same machine creatable.
  const provided = machine.provide({
    actions: { setup: () => {}, log: () => {} },
    guards: { allowed: () => true },
    actors: { fetch: fromCallback(() => {}) },
    delays: { slow: 10 },
  })

  expect(() => createActor(provided)).not.toThrow()
})

it("skips actors and delays for simulation actors and checks invoked child machines", () => {
  const child = createUntypedMachine({
    id: "child",
    initial: "a",
    states: { a: { on: { GO: { guard: "childGuard" } } } },
  })
  const parent = createUntypedMachine({
    id: "parent",
    initial: "a",
    states: {
      a: { invoke: { src: child } },
      b: { after: { later: "a" }, invoke: { src: "missing" } },
    },
  })

  expect(() => createActor(parent)).toThrow(
    /machine "child":\n {2}guard "childGuard"/,
  )
  expect(() => createActor(parent, { effects: false })).not.toThrow()
})

it("rejects static context values that structuredClone cannot reproduce", () => {
  class Counter {
    count = 0
    inc(): void {
      this.count++
    }
  }

  expect(() =>
    createMachine({
      context: { counter: new Counter() },
      initial: "a",
      states: { a: {} },
    }),
  ).toThrow(
    /machine\.context\.counter: is a Counter instance.*use a context factory instead: context: \(\) =>/,
  )
  expect(() =>
    createMachine({
      context: { nested: { list: [{ run: () => 1 }] } },
      initial: "a",
      states: { a: {} },
    }),
  ).toThrow(/machine\.context\.nested\.list\[0\]\.run: is a function/)
  expect(() =>
    createMachine({
      context: { tag: Symbol("x") },
      initial: "a",
      states: { a: {} },
    }),
  ).toThrow(/machine\.context\.tag: is a symbol/)
  expect(() =>
    createMachine({
      context: { byKey: new Map([["k", new Counter()]]) },
      initial: "a",
      states: { a: {} },
    }),
  ).toThrow(/machine\.context\.byKey\.get\(k\): is a Counter instance/)
})

it("accepts plain data, structured-clone builtins, cycles and context factories", () => {
  const cyclic: Record<string, unknown> = { name: "loop" }

  cyclic.self = cyclic
  const machine = createMachine({
    context: {
      when: new Date(0),
      tags: new Set(["a"]),
      lookup: new Map([["k", { n: 1 }]]),
      bytes: new Uint8Array([1, 2]),
      cyclic,
      nothing: null,
      big: 1n,
    },
    initial: "a",
    states: { a: {} },
  })
  const context = createActor(machine).getSnapshot().context as {
    when: Date
    lookup: Map<string, { n: number }>
  }

  expect(context.when).toBeInstanceOf(Date)
  expect(context.lookup.get("k")).toEqual({ n: 1 })

  class Counter {
    count = 0
  }
  const factory = createMachine({
    context: () => ({ counter: new Counter() }),
    initial: "a",
    states: { a: {} },
  })

  expect(createActor(factory).getSnapshot().context.counter).toBeInstanceOf(
    Counter,
  )
})

it("uses one definition-path style for compile and runtime errors", () => {
  expect(() =>
    createMachine({
      initial: "a",
      states: { a: { on: { GO: "nope" } } },
    }),
  ).toThrow(
    /^machine\.states\.a\.on\.GO\.target: unknown state target segment "nope"/,
  )
  expect(() =>
    createMachine({
      initial: "a",
      states: {
        a: {
          initial: "x",
          states: { x: { entry: [() => {}, { bogus: true } as never] } },
        },
      },
    }),
  ).toThrow(/^machine\.states\.a\.states\.x\.entry:/)

  const guarded = createMachine({
    initial: "a",
    states: {
      a: {
        states: { x: {} },
        initial: "x",
        on: { GO: { guard: () => 1 as unknown as boolean, target: "b" } },
      },
      b: {},
    },
  })
  const actor = createActor(guarded, { reportError: () => {} }).start()

  actor.send({ type: "GO" })
  expect((actor.getSnapshot().error as Error).message).toMatch(
    /^machine\.states\.a\.on\.GO\.guard: guard must return a synchronous boolean/,
  )
})

it("explains an empty states map combined with initial", () => {
  expect(() =>
    createMachine({
      initial: "a",
      states: {},
    } as never),
  ).toThrow(
    /machine\.initial: initial "a" has no child state to start in because machine\.states is empty; add the child states or remove initial/,
  )
  expect(() =>
    createMachine({
      initial: "a",
      states: { a: { initial: "z", states: { x: {} } } },
    }),
  ).toThrow(
    /machine\.states\.a\.initial: unknown child "z"; expected one of "x"/,
  )
})

it("still reports a failure while persistCheckpoints clears the checkpoint", () => {
  const { received, reportError } = reports()
  const failure = new Error("persisted failure")
  const cleared: string[] = []
  const machine = createMachine(
    {
      id: "persisted",
      version: "1",
      initial: "a",
      states: { a: { on: { GO: { actions: "explode" } } } },
    },
    {
      actions: {
        explode: () => {
          throw failure
        },
      },
    },
  )
  const actor = createActor(machine, { reportError }).start()

  persistCheckpoints(actor, {
    save: () => {},
    clear: () => {
      cleared.push("clear")
    },
  })
  actor.send({ type: "GO" })

  expect(cleared).toEqual(["clear"])
  expect(received).toHaveLength(1)
  expect(received[0]!.cause).toBe(failure)
})

it.each([
  [
    "a null-prototype object",
    () => Object.create(null) as object,
    "a thrown value that cannot be converted to a string",
  ],
  [
    "an Error whose message is a null-prototype object",
    () => Object.assign(new Error(), { message: Object.create(null) as never }),
    "a thrown value that cannot be converted to a string",
  ],
  [
    "an Error whose message is a symbol",
    () => Object.assign(new Error(), { message: Symbol("opaque") as never }),
    "Symbol(opaque)",
  ],
])("reports %s without throwing from send", (_, make, detail) => {
  const { received, reportError } = reports()
  const thrown = make()
  const machine = createMachine(
    {
      id: "opaque",
      initial: "a",
      states: { a: { on: { GO: { actions: "explode" } } } },
    },
    {
      actions: {
        explode: () => {
          throw thrown
        },
      },
    },
  )
  const actor = createActor(machine, { reportError }).start()

  expect(() => actor.send({ type: "GO" })).not.toThrow()
  expect(actor.getSnapshot().error).toBe(thrown)
  expect(received).toHaveLength(1)
  expect(received[0]!.cause).toBe(thrown)
  expect(received[0]!.message).toContain(detail)
})
