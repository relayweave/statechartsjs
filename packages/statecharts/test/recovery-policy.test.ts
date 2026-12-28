import { expect, it } from "vitest"
import { createActor, fromCallback, setup, restoreActor } from "../src/index.js"

it("passes the same decoded root context to root and nested restart policies before starting resources", () => {
  let starts = 0
  const service = fromCallback<never, { operationId: string }>(() => {
    starts++
  })
  const child = setup({
    types: {} as { context: { child: number } },
    actors: { stream: service },
  }).createMachine({
    id: "policy-child",
    version: "1",
    context: { child: 2 },
    invoke: {
      id: "nested-stream",
      src: "stream",
      input: { operationId: "op-7" },
    },
  })
  const machine = setup({
    types: {} as { context: { operationId: string } },
    actors: { child, stream: service },
  }).createMachine({
    id: "policy-root",
    version: "1",
    context: { operationId: "op-7" },
    invoke: [
      {
        id: "direct-stream",
        src: "stream",
        input: ({ context }) => ({ operationId: context.operationId }),
      },
      { id: "child", src: "child" },
    ],
  })
  const original = createActor(machine).start()
  const saved = original.getPersistedSnapshot()

  original.stop()
  const observed: {
    path: readonly string[]
    context: unknown
    starts: number
  }[] = []
  const decoded = { operationId: "op-7" }
  let rootDecodes = 0
  let childDecodes = 0
  const restored = restoreActor(machine, {
    snapshot: saved,
    restore: {
      context(value) {
        if (
          typeof value !== "object" ||
          value === null ||
          !("operationId" in value) ||
          value.operationId !== "op-7"
        )
          throw new TypeError("invalid root")
        rootDecodes++

        return decoded
      },
      childContext(value) {
        if (
          typeof value !== "object" ||
          value === null ||
          !("child" in value) ||
          value.child !== 2
        )
          throw new TypeError("invalid child")
        childDecodes++

        return { child: 2 }
      },
      restartInvocations(invocation, context) {
        observed.push({ path: invocation.path, context, starts })

        return (
          typeof invocation.input === "object" &&
          invocation.input !== null &&
          "operationId" in invocation.input &&
          invocation.input.operationId === context.operationId
        )
      },
    },
  })

  try {
    expect(rootDecodes).toBe(1)
    expect(childDecodes).toBe(1)
    expect(observed).toEqual([
      { path: ["direct-stream"], context: decoded, starts: 2 },
      { path: ["child", "nested-stream"], context: decoded, starts: 2 },
    ])
    expect(observed.every((entry) => entry.context === decoded)).toBe(true)
    expect(restored.getSnapshot().context).toBe(decoded)
    restored.start()
    expect(starts).toBe(4)
  } finally {
    restored.stop()
  }
})

it.each(["throws", "async"] as const)(
  "rejects a decoder that %s before approving or restarting work",
  (kind) => {
    let starts = 0
    let approvals = 0
    const machine = setup({
      types: {} as { context: unknown },
      actors: {
        stream: fromCallback<never, void>(() => {
          starts++
        }),
      },
    }).createMachine({
      id: "policy-validation",
      version: "1",
      context: {},
      invoke: { src: "stream" },
    })
    const original = createActor(machine).start()
    const snapshot = original.getPersistedSnapshot()

    original.stop()
    expect(() =>
      restoreActor(machine, {
        snapshot,
        restore: {
          context() {
            if (kind === "throws") throw new TypeError("invalid root context")

            return Promise.resolve({})
          },
          restartInvocations() {
            approvals++

            return true
          },
        },
      }),
    ).toThrow(
      kind === "throws"
        ? /invalid root context/
        : /restore.context.*synchronous/,
    )
    expect(approvals).toBe(0)
    expect(starts).toBe(1)
  },
)
