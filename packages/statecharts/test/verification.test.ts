import { expect, it } from "vitest"
import { assign, fromCallback, fromPromise, setup } from "../src/index.js"
import type { Machine } from "../src/index.js"
import {
  checkMachine,
  defineCheck,
  parseVerificationReport,
  replayCheck,
  serviceCases,
} from "../src/verification.js"
import type { CheckOptions, VerificationStep } from "../src/verification.js"

function approvalMachine(guarded: boolean) {
  return setup({
    types: {} as {
      context: { approved: boolean; title: string }
      events:
        | { type: "APPROVE" }
        | { type: "EDIT"; title: string }
        | { type: "PUBLISH" }
    },
  }).createMachine({
    id: "review",
    context: { approved: false, title: "Draft" },
    initial: "editing",
    states: {
      editing: {
        on: {
          APPROVE: { target: "reviewed", actions: assign({ approved: true }) },
        },
      },
      reviewed: {
        on: {
          EDIT: {
            actions: assign(({ event }) => ({
              title: event.title,
              approved: false,
            })),
          },
          PUBLISH: {
            target: "published",
            guard: ({ context }) => !guarded || context.approved,
          },
        },
      },
      published: { type: "final" },
    },
  })
}

const approvalOptions: CheckOptions<
  { approved: boolean; title: string },
  { type: "APPROVE" } | { type: "EDIT"; title: string } | { type: "PUBLISH" },
  unknown,
  unknown
> = {
  name: "Publishing requires current approval",
  events: [
    { type: "APPROVE" },
    { type: "EDIT", title: "Changed" },
    { type: "PUBLISH" },
  ],
  invariants: {
    "Published documents require approval": (snapshot) =>
      !snapshot.matches("published") || snapshot.context.approved,
  },
  bounds: { depth: 3, executions: 1000 },
}

it("finds the shortest real approval counterexample and replays it; the fixed guard passes the same scope", async () => {
  const broken = approvalMachine(false)
  const report = await checkMachine(broken, approvalOptions)

  expect(report.status).toBe("violated")
  expect(report.counterexample?.rule).toBe(
    "Published documents require approval",
  )
  expect(
    report.counterexample?.frames.map((frame) =>
      frame.step?.type === "event" ? frame.step.event.type : null,
    ),
  ).toEqual([null, "APPROVE", "EDIT", "PUBLISH"])
  expect(report.counterexample?.frames.at(-1)?.snapshot.context).toEqual({
    approved: false,
    title: "Changed",
  })
  const steps = report.counterexample!.frames.flatMap((frame) =>
    frame.step ? [frame.step] : [],
  )
  const frames = await replayCheck(broken, approvalOptions, steps)

  expect(frames).toEqual(report.counterexample?.frames)
  expect(
    (await checkMachine(approvalMachine(true), approvalOptions)).status,
  ).toBe("bounded")
  expect(parseVerificationReport(JSON.stringify(report))).toEqual(report)
})

it("checks entry assignments and all initial input examples", async () => {
  const model = setup({
    types: {} as { context: { count: number }; input: number },
  }).createMachine({
    context: ({ input }) => ({ count: input }),
    entry: assign(({ context }) => ({ count: context.count + 1 })),
  })
  const report = await checkMachine(model, {
    name: "Entry count",
    inputs: [0, 1],
    events: [],
    invariants: { "Count is below two": ({ context }) => context.count < 2 },
    bounds: { depth: 0, executions: 10 },
  })

  expect(report.counterexample?.inputIndex).toBe(1)
  expect(report.counterexample?.frames[0]?.snapshot.context).toEqual({
    count: 2,
  })
})

it("never executes original actions or provider code, including in invoked children", async () => {
  let writes = 0
  const request = fromPromise<number>(() => {
    writes++

    return 99
  })
  const child = setup({ actors: { request } }).createMachine({
    initial: "loading",
    entry: () => {
      writes++
    },
    states: {
      loading: { invoke: { src: "request", onDone: "done" } },
      done: { type: "final" },
    },
  })
  const parent = setup({ actors: { child } }).createMachine({
    initial: "running",
    states: {
      running: { invoke: { src: "child", onDone: "done" } },
      done: { type: "final" },
    },
  })
  const report = await checkMachine(parent, {
    name: "Child service isolation",
    events: [],
    services: [serviceCases(request, { resolve: [7] })],
    invariants: { "No writes": () => writes === 0 },
    bounds: { depth: 1, executions: 20 },
  })

  expect(report.status).toBe("bounded")
  expect(writes).toBe(0)
  const frames = await replayCheck(
    parent,
    {
      name: "Child completion",
      events: [],
      services: [serviceCases(request, { resolve: [7] })],
      invariants: { "No writes": () => writes === 0 },
      bounds: { depth: 1, executions: 20 },
    },
    [{ type: "resolve", service: 0, outcome: 0 }],
  )

  expect(frames.at(-1)?.snapshot.status).toBe("done")
})

function requestMachine(exitsOnCancel: boolean) {
  const request = fromPromise<number, { attempt: number }>(() => {
    throw new Error("Real I/O must not run")
  })
  const machine = setup({
    types: {} as {
      context: { attempt: number; cancelled: boolean; receipt: number }
      events: { type: "START" } | { type: "CANCEL" }
    },
    actors: { request },
  }).createMachine({
    id: "requests",
    context: { attempt: 0, cancelled: false, receipt: 0 },
    initial: "idle",
    states: {
      idle: {
        on: {
          START: {
            target: "loading",
            actions: assign(({ context }) => ({
              attempt: context.attempt + 1,
              cancelled: false,
              receipt: 0,
            })),
          },
        },
      },
      loading: {
        invoke: {
          src: "request",
          input: ({ context }) => ({ attempt: context.attempt }),
          onDone: {
            target: "done",
            actions: assign(({ event }) => ({ receipt: event.output })),
          },
          onError: "idle",
        },
        on: {
          CANCEL: {
            ...(exitsOnCancel ? { target: "idle" } : {}),
            actions: assign({ cancelled: true }),
          },
        },
      },
      done: { type: "final" },
    },
  })

  return { request, machine }
}

it("explores cancelled and retried promise completions through real invocation tokens", async () => {
  const { request, machine } = requestMachine(true)

  type RequestEvent =
    typeof machine extends Machine<
      infer _C,
      infer E,
      infer _I,
      infer _O,
      infer _Em
    >
      ? E
      : never
  const options: CheckOptions<
    { attempt: number; cancelled: boolean; receipt: number },
    RequestEvent,
    unknown,
    unknown
  > = {
    name: "Cancellation isolation",
    events: [{ type: "START" }, { type: "CANCEL" }],
    services: [
      serviceCases(request, { resolve: [7], reject: ["unavailable"] }),
    ],
    invariants: {
      "Cancelled requests cannot change the receipt": ({ context }) =>
        !context.cancelled || context.receipt === 0,
    },
    bounds: { depth: 5, executions: 3000 },
  }
  const steps: VerificationStep<RequestEvent>[] = [
    { type: "event", event: { type: "START" } },
    { type: "event", event: { type: "CANCEL" } },
    { type: "event", event: { type: "START" } },
    { type: "resolve", service: 0, outcome: 0 },
    { type: "resolve", service: 1, outcome: 0 },
  ]
  const frames = await replayCheck(machine, options, steps)

  expect(frames.find((frame) => frame.index === 4)?.snapshot.value).toBe(
    "loading",
  )
  expect(frames.find((frame) => frame.index === 4)?.snapshot.context).toEqual({
    attempt: 2,
    cancelled: false,
    receipt: 0,
  })
  expect(frames.at(-1)?.snapshot.status).toBe("done")
  expect(
    frames.at(-1)?.services.map((service) => ({
      aborted: service.aborted,
      settled: service.settled,
    })),
  ).toEqual([
    { aborted: true, settled: true },
    { aborted: true, settled: true },
  ])
  expect((await checkMachine(machine, options)).status).toBe("bounded")

  const broken = requestMachine(false)
  const report = await checkMachine(broken.machine, {
    ...options,
    services: [serviceCases(broken.request, { resolve: [7] })],
  })

  expect(report.status).toBe("violated")
  expect(report.counterexample?.frames.at(-1)?.index).toBe(3)
  expect(report.counterexample?.frames.at(-1)?.snapshot.context).toMatchObject({
    cancelled: true,
    receipt: 7,
  })
})

it("checks intermediate settled publications from synchronous callback startup, not only its final snapshot", async () => {
  const stream = fromCallback<{ type: "DATA"; value: number }>(() => {
    throw new Error("Real subscription must not run")
  })
  const model = setup({
    types: {} as {
      context: { value: number }
      events: { type: "DATA"; value: number }
    },
    actors: { stream },
  }).createMachine({
    context: { value: 0 },
    invoke: { src: "stream" },
    on: { DATA: { actions: assign(({ event }) => ({ value: event.value })) } },
  })
  const report = await checkMachine(model, {
    name: "Synchronous stream",
    events: [],
    services: [
      serviceCases(stream, {
        startup: [
          { type: "DATA", value: 1 },
          { type: "DATA", value: 0 },
        ],
      }),
    ],
    invariants: {
      "Value must not become one": ({ context }) => context.value !== 1,
    },
    bounds: { depth: 0, executions: 10 },
  })

  expect(report.status).toBe("violated")
  expect(report.counterexample?.frames.at(-1)?.index).toBe(0)
  expect(report.counterexample?.frames.at(-1)?.snapshot.context).toEqual({
    value: 1,
  })
})

it("retains callback cleanup and ignores late emissions/errors after stop", async () => {
  const stream = fromCallback<{ type: "DATA"; value: number }>(() => {})
  const model = setup({
    types: {} as {
      context: { value: number }
      events: { type: "DATA"; value: number }
    },
    actors: { stream },
  }).createMachine({
    context: { value: 0 },
    invoke: { src: "stream" },
    on: { DATA: { actions: assign(({ event }) => ({ value: event.value })) } },
  })
  const frames = await replayCheck(
    model,
    {
      name: "Stopped stream",
      events: [],
      stop: true,
      services: [
        serviceCases(stream, {
          emit: [{ type: "DATA", value: 7 }],
          error: ["late error"],
        }),
      ],
      invariants: { "Stopped state is stable": () => true },
      bounds: { depth: 3, executions: 100 },
    },
    [
      { type: "stop" },
      { type: "emit", service: 0, outcome: 0 },
      { type: "error", service: 0, outcome: 0 },
    ],
  )

  expect(frames.at(-1)?.snapshot).toMatchObject({
    status: "stopped",
    context: { value: 0 },
  })
  expect(frames.at(-1)?.services[0]).toMatchObject({
    aborted: true,
    disposals: 1,
  })
})

it("uses the real timer/hierarchy/parallel planner and exposes guard evidence", async () => {
  const model = setup({
    types: {} as { context: { ready: boolean }; events: { type: "GO" } },
  }).createMachine({
    id: "parallel",
    context: { ready: false },
    type: "parallel",
    states: {
      left: {
        initial: "waiting",
        states: {
          waiting: {
            after: { 5: { target: "ready", actions: assign({ ready: true }) } },
          },
          ready: {},
        },
      },
      right: {
        initial: "waiting",
        states: {
          waiting: {
            on: {
              GO: { target: "ready", guard: ({ context }) => context.ready },
            },
          },
          ready: {},
        },
      },
    },
  })
  const report = await checkMachine(model, {
    name: "Parallel timing",
    events: [{ type: "GO" }],
    invariants: {
      "Right cannot finish": (snapshot) =>
        !snapshot.matches({ right: "ready" }),
    },
    bounds: { depth: 2, executions: 20 },
  })

  expect(report.status).toBe("violated")
  expect(report.counterexample?.frames.at(-1)?.time).toBe(5)
  expect(
    report.counterexample?.frames
      .at(-1)
      ?.inspections.some(
        (inspection) =>
          inspection.type === "guard" && inspection.result === true,
      ),
  ).toBe(true)
})

it("reports exhausted budgets and unmodeled services as incomplete rather than passing", async () => {
  const model = setup({
    types: {} as { events: { type: "TICK" } },
  }).createMachine({})
  const budget = await checkMachine(model, {
    name: "Budget",
    events: [{ type: "TICK" }],
    invariants: { Valid: () => true },
    bounds: { depth: 8, executions: 2 },
  })

  expect(budget.status).toBe("incomplete")
  expect(budget.explored).toBe(2)
  const request = fromPromise(() => 1)
  const missing = await checkMachine(
    setup({ actors: { request } }).createMachine({
      invoke: { src: "request", onError: {} },
    }),
    {
      name: "Missing environment",
      events: [],
      invariants: { Valid: () => true },
      bounds: { depth: 1, executions: 20 },
    },
  )

  expect(missing.status).toBe("incomplete")
  expect(missing.reason).toContain("declare serviceCases")
})

it("rejects empty checks and surfaces broken predicates as incomplete", async () => {
  const model = setup({}).createMachine({})

  expect(() =>
    defineCheck(model, {
      name: "Empty",
      events: [],
      invariants: {},
      bounds: { depth: 0, executions: 1 },
    }),
  ).toThrow(/at least one requirement/)
  const report = await checkMachine(model, {
    name: "Broken assertion",
    events: [],
    invariants: {
      Requirement: () => {
        throw new Error("assertion unavailable")
      },
    },
    bounds: { depth: 0, executions: 1 },
  })

  expect(report.status).toBe("incomplete")
  expect(report.reason).toContain("assertion unavailable")
})

it("rejects malformed inert artifacts without calling accessors or accepting executable fields", async () => {
  const report = await checkMachine(approvalMachine(false), approvalOptions)

  expect(() => parseVerificationReport({ ...report, version: 2 })).toThrow(
    /version/,
  )
  expect(() =>
    parseVerificationReport({ ...report, execute: "fetch('/write')" }),
  ).toThrow(/unsupported field/)
  let reads = 0
  const malicious = {
    get version() {
      reads++

      return 1
    },
  }

  expect(() => parseVerificationReport(malicious)).toThrow(/accessors/)
  expect(reads).toBe(0)
  const invalid = structuredClone(report)

  if (invalid.counterexample)
    Object.assign(invalid.counterexample.frames[0]!.snapshot, {
      active: ["missing-state"],
    })
  expect(() => parseVerificationReport(invalid)).toThrow(/unknown graph state/)
})

it("terminates synchronous service reentry cycles as incomplete instead of hanging the CLI", async () => {
  const stream = fromCallback<{ type: "TURN" }, void>(() => {})
  const model = setup({
    types: {} as { events: { type: "TURN" } },
    actors: { stream },
  }).createMachine({
    initial: "listening",
    states: {
      listening: {
        invoke: { src: "stream" },
        on: { TURN: { target: "listening", reenter: true } },
      },
    },
  })
  const report = await checkMachine(model, {
    name: "Reentrant startup",
    events: [],
    services: [serviceCases(stream, { startup: [{ type: "TURN" }] })],
    invariants: {
      "Actor is active": (snapshot) => snapshot.status === "active",
    },
    bounds: { depth: 0, executions: 1 },
  })

  expect(report.status).toBe("incomplete")
  expect(report.reason).toContain("1000 runtime macrosteps")
})
