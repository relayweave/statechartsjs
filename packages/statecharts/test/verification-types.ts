import { expectTypeOf } from "vitest"
import { fromCallback, fromPromise, setup } from "../src/index.js"
import {
  checkMachine,
  defineCheck,
  replayCheck,
  serviceCases,
} from "../src/verification.js"

export function checkedVerificationContracts(): void {
  const request = fromPromise<{ receipt: string }, { id: number }>(
    async ({ input }) => ({ receipt: String(input.id) }),
  )
  const stream = fromCallback<{ type: "DATA"; value: number }, void>(() => {})
  const machine = setup({
    types: {} as {
      context: { count: number }
      events: { type: "EDIT"; value: number }
      input: { count: number }
    },
  }).createMachine({ context: ({ input }) => ({ count: input.count }) })

  defineCheck(machine, {
    name: "Typed check",
    inputs: [{ count: 0 }],
    events: [{ type: "EDIT", value: 1 }],
    services: [
      serviceCases(request, { resolve: [{ receipt: "ok" }] }),
      serviceCases(stream, { emit: [{ type: "DATA", value: 1 }] }),
    ],
    invariants: {
      "Count remains finite": (snapshot, observation) => {
        expectTypeOf(snapshot.context.count).toEqualTypeOf<number>()
        expectTypeOf(observation.services[0]?.aborted).toEqualTypeOf<
          boolean | undefined
        >()
        // @ts-expect-error verification does not make context writable
        snapshot.context.count = 1

        return Number.isFinite(snapshot.context.count)
      },
    },
    bounds: { depth: 1, executions: 10 },
  })
  // @ts-expect-error machine input is still mandatory in checks
  void checkMachine(machine, {
    name: "Missing input",
    events: [],
    invariants: { valid: () => true },
    bounds: { depth: 0, executions: 1 },
  })
  void checkMachine(machine, {
    name: "Wrong event",
    inputs: [{ count: 0 }],
    // @ts-expect-error required event payload cannot be omitted
    events: [{ type: "EDIT" }],
    invariants: { valid: () => true },
    bounds: { depth: 1, executions: 10 },
  })
  void checkMachine(machine, {
    name: "Wrong input",
    // @ts-expect-error initial input retains its payload type
    inputs: [{ count: "wrong" }],
    events: [],
    invariants: { valid: () => true },
    bounds: { depth: 0, executions: 1 },
  })
  serviceCases(request, {
    // @ts-expect-error provider outcome retains the actual source output contract
    resolve: [{ receipt: 42 }],
  })
  serviceCases(stream, {
    // @ts-expect-error callback events retain their required payload
    emit: [{ type: "DATA" }],
  })
  serviceCases(request, {
    // @ts-expect-error promise sources cannot declare callback emissions
    emit: [{ type: "DATA", value: 1 }],
  })
  serviceCases(request, {
    // @ts-expect-error promise sources cannot declare callback startup emissions
    startup: [{ type: "DATA", value: 1 }],
  })
  serviceCases(stream, {
    // @ts-expect-error callback sources cannot declare finite promise results
    resolve: [undefined],
  })
  serviceCases(stream, {
    // @ts-expect-error callback sources cannot declare promise rejections
    reject: ["failure"],
  })
  const spreadCases = {
    ...serviceCases(request, { resolve: [{ receipt: "ok" }] }),
    resolve: [{ receipt: 42 }],
  }

  void checkMachine(machine, {
    name: "Spread service cases retain their nominal boundary",
    inputs: [{ count: 0 }],
    events: [],
    // @ts-expect-error spreading and overriding cannot forge typed service cases
    services: [spreadCases],
    invariants: { valid: () => true },
    bounds: { depth: 0, executions: 1 },
  })
  void checkMachine(machine, {
    name: "Service cases require typed constructor",
    inputs: [{ count: 0 }],
    events: [],
    services: [
      // @ts-expect-error manually forged cases bypass source-specific outcome typing
      {
        source: request,
        resolve: [{ receipt: 42 }],
        reject: [],
        emit: [],
        error: [],
        startup: [],
      },
    ],
    invariants: { valid: () => true },
    bounds: { depth: 0, executions: 1 },
  })
  void replayCheck(
    machine,
    {
      name: "Replay event typing",
      inputs: [{ count: 0 }],
      events: [{ type: "EDIT", value: 1 }],
      invariants: { valid: () => true },
      bounds: { depth: 1, executions: 10 },
    },
    [
      // @ts-expect-error replay events retain the machine's required payload
      { type: "event", event: { type: "EDIT" } },
    ],
  )
}
