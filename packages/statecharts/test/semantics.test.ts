import { expect, it } from "vitest"
import {
  assign,
  createActor,
  createMachine,
  emit,
  parseGraph,
  raise,
  setup,
  type InspectionEvent,
} from "../src/index.js"

it("settles eventless routing before FIFO raised events, preserving the causal event object", () => {
  type Event =
    | { type: "GO"; payload: { id: number } }
    | { type: "A" }
    | { type: "B" }
  const observed: object[] = []
  const machine = setup({
    types: {} as { context: { trail: string[] }; events: Event },
  }).createMachine({
    context: { trail: [] },
    initial: "a",
    on: {
      A: {
        actions: assign(({ context }) => ({ trail: [...context.trail, "A"] })),
      },
      B: {
        actions: assign(({ context }) => ({ trail: [...context.trail, "B"] })),
      },
    },
    states: {
      a: {
        exit: ({ event }) => {
          observed.push(event)
        },
        on: {
          GO: {
            target: "choice",
            actions: [
              assign(({ context }) => ({ trail: [...context.trail, "GO"] })),
              ({ event }) => {
                observed.push(event)
              },
              raise({ type: "A" }),
              raise({ type: "B" }),
            ],
          },
        },
      },
      choice: {
        entry: ({ event }) => {
          observed.push(event)
        },
        always: "settled",
        exit: ({ event }) => {
          observed.push(event)
        },
      },
      settled: {
        entry: ({ event }) => {
          observed.push(event)
        },
      },
    },
  })
  const actor = createActor(machine)
  const values: string[][] = []

  actor.subscribe((snapshot) => {
    values.push([...snapshot.context.trail])
  })
  actor.start()
  const event: Event = { type: "GO", payload: { id: 42 } }

  actor.send(event)
  expect(actor.getSnapshot().value).toBe("settled")
  expect(values).toEqual([[], ["GO", "A", "B"]])
  expect(observed).toHaveLength(5)
  expect(observed.every((causal) => causal === event)).toBe(true)
  actor.stop()
})

it("matches complete nested paths and subsets, and retains ancestor tags/metadata", () => {
  const actor = createActor(
    createMachine({
      initial: "form",
      states: {
        form: {
          initial: "a",
          tags: "form",
          meta: { label: "Form" },
          states: {
            a: { tags: "editing", meta: { version: 1 }, on: { NEXT: "b" } },
            b: { meta: { version: 2 } },
          },
        },
      },
    }),
  ).start()
  const first = actor.getSnapshot()

  expect(first.matches("form.a")).toBe(true)
  expect(first.matches("a")).toBe(false)
  expect(first.matches({ form: "a" })).toBe(true)
  expect(first.matches({ form: "ab" })).toBe(false)
  expect(first.matches({ other: "a" })).toBe(false)
  expect(first.hasTag("form")).toBe(true)
  expect(first.hasTag("editing")).toBe(true)
  actor.send({ type: "NEXT" })
  expect(actor.getSnapshot().getMeta()).toEqual({
    "machine.form": { label: "Form" },
    "machine.form.b": { version: 2 },
  })
  expect(actor.getSnapshot().hasTag("editing")).toBe(false)
  expect(first.matches("form.a")).toBe(true)
  actor.stop()
})

it("initializes typed input per actor and supports property-map assignments without mutation", () => {
  const machine = setup({
    types: {} as {
      context: { count: number }
      events: { type: "RESET" }
      input: { seed: number }
    },
  }).createMachine({
    context: ({ input }) => ({ count: input.seed }),
    entry: assign({ count: ({ context }) => context.count + 1 }),
    on: { RESET: { actions: assign({ count: 0 }) } },
  })
  const first = createActor(machine, { input: { seed: 2 } }).start()
  const second = createActor(machine, { input: { seed: 10 } }).start()
  const previous = first.getSnapshot()

  expect(previous.context.count).toBe(3)
  first.send({ type: "RESET" })
  expect(first.getSnapshot().context.count).toBe(0)
  expect(previous.context.count).toBe(3)
  expect(second.getSnapshot().context.count).toBe(11)
  first.stop()
  second.stop()
})

it("propagates final output through compound completion with the actual completion payload", () => {
  let outputEvent: object | undefined
  const machine = setup({
    types: {} as {
      context: { receipt: number }
      events: { type: "FINISH"; extra: number }
      output: number
    },
  }).createMachine({
    context: { receipt: 0 },
    initial: "work",
    output: ({ context }) => context.receipt,
    states: {
      work: {
        initial: "pending",
        onDone: {
          target: "done",
          actions: assign(({ event }) => {
            if (typeof event.output !== "number")
              throw new Error("expected numeric completion output")

            return { receipt: event.output }
          }),
        },
        states: {
          pending: { on: { FINISH: "finished" } },
          finished: {
            type: "final",
            output: ({ event }) => {
              if (event.type !== "FINISH")
                throw new Error(
                  "expected FINISH as the final state's causal event",
                )
              outputEvent = event

              return event.extra + 2
            },
          },
        },
      },
      done: { type: "final" },
    },
  })
  const actor = createActor(machine).start()
  const event = { type: "FINISH" as const, extra: 3 }

  actor.send(event)
  expect(outputEvent).toBe(event)
  expect(actor.getSnapshot().output).toBe(5)
  expect(actor.getSnapshot().status).toBe("done")
})

it("restores deep history across every orthogonal region", () => {
  const actor = createActor(
    createMachine({
      id: "history",
      initial: "work",
      states: {
        work: {
          type: "parallel",
          on: { PAUSE: "closed" },
          states: {
            left: { initial: "a", states: { a: { on: { LEFT: "b" } }, b: {} } },
            right: {
              initial: "c",
              states: { c: { on: { RIGHT: "d" } }, d: {} },
            },
            memory: { type: "history", history: "deep", target: "left.a" },
          },
        },
        closed: { on: { RESUME: "work.memory" } },
      },
    }),
  ).start()

  actor.send({ type: "LEFT" })
  actor.send({ type: "RIGHT" })
  actor.send({ type: "PAUSE" })
  actor.send({ type: "RESUME" })
  expect(actor.getSnapshot().value).toEqual({ work: { left: "b", right: "d" } })
  actor.stop()
})

it("an explicit forbidden region blocks only its branch, not compatible transitions elsewhere", () => {
  let rootActions = 0
  const actor = createActor(
    createMachine({
      type: "parallel",
      on: {
        GO: {
          actions: () => {
            rootActions++
          },
        },
      },
      states: {
        left: { initial: "a", states: { a: { on: { GO: undefined } } } },
        right: { initial: "x", states: { x: { on: { GO: "y" } }, y: {} } },
      },
    }),
  ).start()

  actor.send({ type: "GO" })
  expect(actor.getSnapshot().value).toEqual({ left: "a", right: "y" })
  expect(rootActions).toBe(0)
  actor.stop()
})

it("emits typed output events independently of input and snapshot subscriptions", () => {
  const machine = setup({
    types: {} as {
      context: { total: number }
      events: { type: "ADD"; amount: number }
      emitted: { type: "changed"; total: number }
    },
  }).createMachine({
    context: { total: 0 },
    on: {
      ADD: {
        actions: [
          assign(({ context, event }) => ({
            total: context.total + event.amount,
          })),
          emit(({ context }) => ({ type: "changed", total: context.total })),
        ],
      },
    },
  })
  const actor = createActor(machine)
  const outputs: number[] = []
  const subscription = actor.on("changed", (event) => outputs.push(event.total))

  actor.start()
  actor.send({ type: "ADD", amount: 2 })
  subscription.unsubscribe()
  actor.send({ type: "ADD", amount: 3 })
  expect(outputs).toEqual([2])
  expect(actor.getSnapshot().context.total).toBe(5)
  actor.stop()
})

it("records actual guard outcomes once and never serializes context when inspection is disabled", () => {
  let guards = 0
  let serializations = 0
  const traces: InspectionEvent[] = []
  const machine = createMachine<{ toJSON: () => object }>({
    context: () => ({
      toJSON: () => {
        serializations++

        return {}
      },
    }),
    initial: "a",
    states: {
      a: {
        on: {
          GO: {
            guard: () => {
              guards++

              return false
            },
            target: "b",
          },
        },
      },
      b: {},
    },
  })
  const plain = createActor(machine).start()

  plain.send({ type: "GO" })
  expect(guards).toBe(1)
  expect(serializations).toBe(0)
  const inspected = createActor(machine, {
    inspect: (trace) => traces.push(trace),
  }).start()

  inspected.send({ type: "GO" })
  expect(guards).toBe(2)
  expect(
    traces
      .filter((trace) => trace.type === "guard")
      .map((trace) => trace.result),
  ).toEqual([false])
  expect(traces.some((trace) => trace.type === "no-transition")).toBe(true)
  expect(
    traces.findLast((trace) => trace.type === "snapshot")?.snapshot?.value,
  ).toBe("a")
  expect(serializations).toBe(0)
  plain.stop()
  inspected.stop()
})

it("fails nonsettling eventless cycles diagnostically and reports a terminal actor error", () => {
  const actor = createActor(
    createMachine({
      id: "cycle",
      initial: "idle",
      states: { idle: { on: { GO: "loop" } }, loop: { always: "loop" } },
    }),
  ).start()
  const errors: unknown[] = []

  actor.subscribe({ error: (error) => errors.push(error) })
  actor.send({ type: "GO" })
  expect(actor.getSnapshot().status).toBe("error")
  expect(String(errors[0])).toMatch(/cycle.*GO.*cycle.loop.*1000/)
})

it("validates definition targets/unknown structural fields and imported hierarchy references", () => {
  expect(() =>
    createMachine({ initial: "a", states: { a: { on: { GO: "missing" } } } }),
  ).toThrow(/on.GO.target.*unknown/)
  const invalidState = { entry: () => {}, surprise: true }

  expect(() =>
    createMachine({ initial: "a", states: { a: invalidState } }),
  ).toThrow(/machine.states.a.surprise/)
  const graph = createMachine({
    initial: "a",
    states: { a: { on: { GO: "b" } }, b: {} },
  }).getGraph()
  const missingTarget = {
    ...graph,
    edges: graph.edges.map((edge) => ({ ...edge, targets: ["missing"] })),
  }

  expect(() => parseGraph(missingTarget)).toThrow(/graph.edges\[0\].targets/)
  expect(() => parseGraph({ ...graph, version: 99 })).toThrow(/graph.version/)
  expect(() =>
    parseGraph({
      ...graph,
      nodes: graph.nodes.map((node) => ({ ...node, parent: node.id })),
    }),
  ).toThrow(/root|cycle/)
})

it("initial final completion is delivered once only when start commits entry effects", () => {
  let entries = 0
  let completions = 0
  const traces: InspectionEvent[] = []
  const actor = createActor(
    createMachine({
      initial: "done",
      entry: () => {
        entries++
      },
      states: { done: { type: "final" } },
    }),
    { inspect: (trace) => traces.push(trace) },
  )

  actor.subscribe({
    complete: () => {
      completions++
    },
  })
  expect(entries).toBe(0)
  expect(completions).toBe(0)
  expect(traces).toEqual([])
  actor.start().start()
  expect(entries).toBe(1)
  expect(completions).toBe(1)
  expect(actor.getSnapshot().status).toBe("done")
})
