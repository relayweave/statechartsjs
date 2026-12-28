// @vitest-environment jsdom
import {
  Activity,
  Component,
  StrictMode,
  createElement,
  useEffect,
  useMemo,
} from "react"
import type { ReactNode } from "react"
import { act, cleanup, render } from "@testing-library/react"
import { renderToString } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  assign,
  createActor,
  fromCallback,
  restoreActor,
  setup,
} from "@relayweave/statecharts"
import type { Actor, RestoreActorOptions } from "@relayweave/statecharts"
import {
  useActorRef,
  useMachine,
  useSelector,
  useThrowOnError,
} from "../src/index.js"

const machine = setup({
  types: {} as {
    context: { count: number }
    events: { type: "ADD"; amount: number }
    input: void
  },
}).createMachine({
  id: "react-counter",
  context: { count: 0 },
  initial: "active",
  states: {
    active: {
      on: {
        ADD: {
          actions: assign(({ context, event }) => ({
            count: context.count + event.amount,
          })),
        },
      },
    },
  },
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
  })
}

function Child({
  target,
}: {
  target: Actor<{ count: number }, { type: "ADD"; amount: number }, void>
}) {
  // Child passive effects run before the owner's, so the actor is not started yet.
  useEffect(() => {
    target.send({ type: "ADD", amount: 2 })
  }, [target])

  return null
}

describe("React statechart hooks", () => {
  it("delivers events a child effect sends before the owner's start effect", () => {
    let seen: number | undefined

    function Owner() {
      const actor = useActorRef(machine)
      const count = useSelector(actor, (snapshot) => snapshot.context.count)

      seen = count

      return createElement(Child, { target: actor })
    }

    render(createElement(Owner))
    expect(seen).toBe(2)
  })

  it("keeps owned actors and their work alive across Activity visibility", async () => {
    let starts = 0
    let cleanups = 0
    let writes = 0
    const stream = fromCallback<never, void>(() => {
      starts++

      return () => {
        cleanups++
      }
    })
    const activityMachine = setup({
      types: {} as {
        context: { count: number }
        events: { type: "ADD"; amount: number } | { type: "WRITE" }
        input: void
      },
    }).createMachine({
      context: { count: 0 },
      initial: "active",
      states: {
        active: {
          invoke: { src: stream },
          on: {
            ADD: {
              actions: assign(({ context, event }) => ({
                count: context.count + event.amount,
              })),
            },
            WRITE: {
              actions: () => {
                writes++
              },
            },
          },
        },
      },
    })
    let owned:
      | Actor<
          { count: number },
          { type: "ADD"; amount: number } | { type: "WRITE" },
          void
        >
      | undefined

    function Probe() {
      owned = useActorRef(activityMachine, { input: undefined })
      const count = useSelector(owned, (snapshot) => snapshot.context.count)

      return createElement(
        "span",
        null,
        `${owned.getSnapshot().status}:${count}`,
      )
    }

    function View({ mode }: { mode: "visible" | "hidden" }) {
      return createElement(Activity, {
        mode,
        children: createElement(StrictMode, null, createElement(Probe)),
      })
    }

    const view = render(createElement(View, { mode: "visible" }))
    const actor = owned

    expect(starts).toBe(1)
    act(() => actor?.send({ type: "ADD", amount: 4 }))
    act(() => actor?.send({ type: "WRITE" }))
    view.rerender(createElement(View, { mode: "hidden" }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(actor?.getSnapshot().status).toBe("active")
    expect(cleanups).toBe(0)

    view.rerender(createElement(View, { mode: "visible" }))
    expect(owned).toBe(actor)
    expect(view.getByText("active:4")).toBeTruthy()
    act(() => actor?.send({ type: "ADD", amount: 3 }))
    act(() => actor?.send({ type: "WRITE" }))
    expect(actor?.getSnapshot().context.count).toBe(7)
    expect(starts).toBe(1)
    expect(writes).toBe(2)
    expect(cleanups).toBe(0)

    view.unmount()
    await act(async () => {
      await Promise.resolve()
    })
    expect(actor?.getSnapshot().status).toBe("stopped")
    expect(cleanups).toBe(1)
  })

  it("starts owned actors in effects and survives StrictMode replay and remount", async () => {
    let entries = 0
    const strictMachine = setup({
      types: {} as {
        context: { count: number }
        events: { type: "ADD"; amount: number }
        input: void
      },
    }).createMachine({
      id: "strict-mode",
      context: { count: 0 },
      initial: "active",
      entry: () => {
        entries += 1
      },
      states: { active: {} },
    })
    let owned:
      | Actor<{ count: number }, { type: "ADD"; amount: number }, void>
      | undefined

    function Probe() {
      owned = useActorRef(strictMachine, { input: undefined })

      return createElement("span", null, "ready")
    }

    const view = render(createElement(StrictMode, null, createElement(Probe)))
    const stoppedActor = owned

    expect(stoppedActor?.getSnapshot().status).toBe("active")
    expect(entries).toBe(1)
    await act(async () => {
      await Promise.resolve()
    })
    expect(stoppedActor?.getSnapshot().status).toBe("active")

    view.unmount()
    await act(async () => {
      await Promise.resolve()
    })
    expect(stoppedActor?.getSnapshot().status).toBe("stopped")
    const remounted = render(createElement(Probe))

    expect(owned?.getSnapshot().status).toBe("active")
    remounted.unmount()
  })

  it("restores owned actors without replay under StrictMode and SSR", async () => {
    type Context = { count: number }
    type Event = { type: "ADD"; amount: number }
    let entries = 0
    const restoredMachine = setup({
      types: {} as {
        context: Context
        events: Event
        input: void
      },
    }).createMachine({
      id: "restored-react-counter",
      version: "1",
      context: { count: 0 },
      initial: "active",
      entry: () => {
        entries += 1
      },
      states: {
        active: {
          on: {
            ADD: {
              actions: assign(({ context, event }) => ({
                count: context.count + event.amount,
              })),
            },
          },
        },
      },
    })
    const original = createActor(restoredMachine, {
      input: undefined,
    }).start()

    original.send({ type: "ADD", amount: 5 })
    const checkpoint = original.getPersistedSnapshot()

    original.stop()

    const options: RestoreActorOptions<Context> = {
      snapshot: checkpoint,
      restore: {
        context(value) {
          if (
            typeof value !== "object" ||
            value === null ||
            !("count" in value) ||
            typeof value.count !== "number"
          )
            throw new TypeError("invalid counter context")

          return { count: value.count }
        },
      },
    }
    let owned: Actor<Context, Event, void> | undefined

    function Probe() {
      owned = useActorRef(restoredMachine, options)
      const count = useSelector(owned, (snapshot) => snapshot.context.count)

      return createElement("span", null, count)
    }

    function ServerProbe() {
      const actor = useActorRef(restoredMachine, options)

      return createElement("span", null, actor.getSnapshot().context.count)
    }

    expect(renderToString(createElement(ServerProbe))).toBe("<span>5</span>")
    expect(entries).toBe(1)

    const view = render(createElement(StrictMode, null, createElement(Probe)))
    const actor = owned

    expect(view.getByText("5")).toBeTruthy()
    expect(actor?.getSnapshot().context.count).toBe(5)
    expect(entries).toBe(1)
    act(() => actor?.send({ type: "ADD", amount: 2 }))
    expect(view.getByText("7")).toBeTruthy()

    view.unmount()
    await act(async () => {
      await Promise.resolve()
    })
    expect(actor?.getSnapshot().status).toBe("stopped")
  })

  it("does not take ownership of a borrowed restored actor", () => {
    type Context = { count: number }
    type Event = { type: "ADD"; amount: number }
    const restoredMachine = setup({
      types: {} as {
        context: Context
        events: Event
        input: void
      },
    }).createMachine({
      id: "borrowed-restored-counter",
      version: "1",
      context: { count: 0 },
      initial: "active",
      states: {
        active: {
          on: {
            ADD: {
              actions: assign(({ context, event }) => ({
                count: context.count + event.amount,
              })),
            },
          },
        },
      },
    })
    const original = createActor(restoredMachine, {
      input: undefined,
    }).start()

    original.send({ type: "ADD", amount: 3 })
    const checkpoint = original.getPersistedSnapshot()

    original.stop()
    const borrowed = restoreActor(restoredMachine, {
      snapshot: checkpoint,
      restore: {
        context(value) {
          if (
            typeof value !== "object" ||
            value === null ||
            !("count" in value) ||
            typeof value.count !== "number"
          )
            throw new TypeError("invalid borrowed counter context")

          return { count: value.count }
        },
      },
    }).start()

    function Probe() {
      const count = useSelector(borrowed, (snapshot) => snapshot.context.count)

      return createElement("span", null, count)
    }

    const view = render(createElement(Probe))

    expect(view.getByText("3")).toBeTruthy()
    view.unmount()
    expect(borrowed.getSnapshot().status).toBe("active")
    borrowed.send({ type: "ADD", amount: 1 })
    expect(borrowed.getSnapshot().context.count).toBe(4)
    borrowed.stop()
  })
  it("does not start actors while rendering on the server", () => {
    let starts = 0
    const serverMachine = setup({
      types: {} as {
        context: { count: number }
        events: { type: "ADD"; amount: number }
        input: void
      },
    }).createMachine({
      id: "server",
      context: { count: 0 },
      initial: "active",
      entry: () => {
        starts += 1
      },
      states: { active: {} },
    })

    function ServerProbe() {
      const actor = useActorRef(serverMachine, { input: undefined })

      return createElement("span", null, actor.getSnapshot().context.count)
    }

    expect(renderToString(createElement(ServerProbe))).toBe("<span>0</span>")
    expect(starts).toBe(0)
  })

  it("does not start an actor from a render abandoned by an error boundary", () => {
    let starts = 0
    const renderFailure = new Error("discard this render")
    const caughtErrors: unknown[] = []
    let abandoned:
      | Actor<{ count: number }, { type: "ADD"; amount: number }, void>
      | undefined
    const abandonedMachine = setup({
      types: {} as {
        context: { count: number }
        events: { type: "ADD"; amount: number }
        input: void
      },
    }).createMachine({
      id: "abandoned",
      context: { count: 0 },
      initial: "active",
      entry: () => {
        starts += 1
      },
      states: { active: {} },
    })

    function AbandonedProbe(): never {
      abandoned = useActorRef(abandonedMachine, { input: undefined })

      throw renderFailure
    }

    class Boundary extends Component<
      { children: ReactNode },
      { failed: boolean }
    > {
      override state = { failed: false }

      static getDerivedStateFromError(): { failed: boolean } {
        return { failed: true }
      }

      override render() {
        return this.state.failed
          ? createElement("span", null, "caught")
          : this.props.children
      }
    }
    const view = render(
      createElement(Boundary, null, createElement(AbandonedProbe)),
      {
        onCaughtError: (error: unknown) => {
          if (error !== renderFailure) throw error
          caughtErrors.push(error)
        },
      },
    )

    expect(view.getByText("caught")).toBeTruthy()
    expect(caughtErrors).toContain(renderFailure)
    expect(starts).toBe(0)
    expect(abandoned?.getSnapshot().status).toBe("active")
  })
  it("uses selector equality to skip renders and leaves borrowed actors running", () => {
    const actor = createActor(machine, { input: undefined }).start()
    let renders = 0

    function Probe() {
      renders += 1
      const parity = useSelector(
        actor,
        (snapshot) => snapshot.context.count % 2,
      )

      return createElement("span", null, parity)
    }

    const view = render(createElement(Probe))

    expect(renders).toBe(1)
    act(() => actor.send({ type: "ADD", amount: 2 }))
    expect(renders).toBe(1)
    expect(view.getByText("0")).toBeTruthy()
    view.unmount()
    expect(actor.getSnapshot().status).toBe("active")

    let remountValue = -1

    function RemountProbe() {
      remountValue = useSelector(actor, (snapshot) => snapshot.context.count)

      return createElement("span", null, remountValue)
    }

    render(createElement(RemountProbe))
    expect(remountValue).toBe(2)
    act(() => actor.send({ type: "ADD", amount: 1 }))
    expect(remountValue).toBe(3)
    actor.stop()
  })
  it("preserves owned state across rerenders with inline initial options", async () => {
    let owned:
      | Actor<{ count: number }, { type: "ADD"; amount: number }, void>
      | undefined

    function Probe() {
      owned = useActorRef(machine, { input: undefined })
      const count = useSelector(owned, (snapshot) => snapshot.context.count)

      return createElement("span", null, count)
    }

    const view = render(createElement(Probe))
    const actor = owned

    act(() => actor?.send({ type: "ADD", amount: 1 }))
    expect(view.getByText("1")).toBeTruthy()
    expect(owned).toBe(actor)
    view.rerender(createElement(Probe))
    expect(view.getByText("1")).toBeTruthy()
    expect(owned).toBe(actor)
    view.unmount()
    await act(async () => {
      await Promise.resolve()
    })
    expect(actor?.getSnapshot().status).toBe("stopped")
  })
})

type Counter = Actor<{ count: number }, { type: "ADD"; amount: number }, void>

function counterMachine(id: string) {
  return setup({
    types: {} as {
      context: { count: number }
      events: { type: "ADD"; amount: number }
      input: void
    },
  }).createMachine({
    id,
    version: "1",
    context: { count: 0 },
    initial: "active",
    states: {
      active: {
        on: {
          ADD: {
            actions: assign(({ context, event }) => ({
              count: context.count + event.amount,
            })),
          },
        },
      },
    },
  })
}

function InlineMachineOwner() {
  useActorRef(counterMachine("inline-warning"))

  return null
}

function StableMachineOwner() {
  const memoized = useMemo(() => counterMachine("memoized"), [])

  useActorRef(machine)
  useActorRef(memoized)

  return null
}

describe("machine identity", () => {
  it("renders a machine created in the component body without a render loop", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const actors = new Set<Counter>()
    let renders = 0

    function Inline() {
      renders += 1
      const [snapshot, send, actor] = useMachine(counterMachine("inline"))

      actors.add(actor)

      return createElement(
        "button",
        { onClick: () => send({ type: "ADD", amount: 1 }) },
        String(snapshot.context.count),
      )
    }

    const view = render(createElement(StrictMode, null, createElement(Inline)))

    act(() => view.getByRole("button").click())
    act(() => view.getByRole("button").click())
    expect(view.getByRole("button").textContent).toBe("2")
    expect(actors.size).toBe(1)
    expect(renders).toBeLessThan(20)
    expect([...actors][0]?.getSnapshot().status).toBe("active")
    view.unmount()
    await flushMicrotasks()
    expect([...actors][0]?.getSnapshot().status).toBe("stopped")
    warn.mockRestore()
  })

  it("warns once per component, naming the cause and the fix", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const view = render(createElement(InlineMachineOwner))

    expect(warn).toHaveBeenCalledTimes(0)
    view.rerender(createElement(InlineMachineOwner))
    view.rerender(createElement(InlineMachineOwner))
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/module scope|useMemo/)
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/key/)
  })

  it("does not warn for a module-level or memoized machine", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    const view = render(createElement(StableMachineOwner))

    view.rerender(createElement(StableMachineOwner))
    expect(warn).not.toHaveBeenCalled()
  })

  it("replaces the actor when the component gets a new key", async () => {
    const seen: Counter[] = []
    const second = counterMachine("second")

    function Owner({ which }: { which: typeof machine }) {
      seen.push(useActorRef(which))

      return null
    }

    const view = render(createElement(Owner, { key: "a", which: machine }))

    view.rerender(createElement(Owner, { key: "b", which: second }))
    await flushMicrotasks()
    expect(seen[0]).not.toBe(seen.at(-1))
    expect(seen[0]?.getSnapshot().status).toBe("stopped")
    expect(seen.at(-1)?.getSnapshot().status).toBe("active")
  })
})

describe("lazy options", () => {
  it("calls a function option once, when the actor is created", () => {
    const options = vi.fn<() => { input: undefined }>(() => ({
      input: undefined,
    }))

    function Owner() {
      useActorRef(machine, options)

      return null
    }

    const view = render(createElement(Owner))

    view.rerender(createElement(Owner))
    view.rerender(createElement(Owner))
    expect(options).toHaveBeenCalledTimes(1)
  })

  it("restores from a checkpoint produced by a lazy function", () => {
    const restorable = counterMachine("restorable")
    const original = createActor(restorable, { input: undefined }).start()

    original.send({ type: "ADD", amount: 4 })
    const checkpoint = original.getPersistedSnapshot()

    original.stop()
    let parses = 0

    function Owner() {
      const actor = useActorRef(restorable, () => {
        parses += 1

        return {
          snapshot: checkpoint,
          restore: {
            context: (value: unknown) => value as { count: number },
          },
        }
      })
      const count = useSelector(actor, (snapshot) => snapshot.context.count)

      return createElement("span", null, count)
    }

    const view = render(createElement(Owner))

    view.rerender(createElement(Owner))
    expect(view.getByText("4")).toBeTruthy()
    expect(parses).toBe(1)
  })
})

const breaking = setup({
  types: {} as {
    context: Record<string, never>
    events: { type: "BREAK" }
    input: void
  },
}).createMachine({
  context: {},
  initial: "ready",
  states: {
    ready: {
      on: {
        BREAK: {
          actions: () => {
            throw new Error("boom")
          },
        },
      },
    },
  },
})

function HealthyOwner() {
  useThrowOnError(useActorRef(breaking))

  return createElement("span", null, "fine")
}

describe("actor failures", () => {
  class Boundary extends Component<
    { children: ReactNode },
    { caught: unknown; failed: boolean }
  > {
    override state = { caught: undefined as unknown, failed: false }

    static getDerivedStateFromError(caught: unknown) {
      return { caught, failed: true }
    }

    override render() {
      return this.state.failed
        ? createElement("span", null, `caught:${String(this.state.caught)}`)
        : this.props.children
    }
  }

  it("exposes a failed actor as a selectable error status, and reports it to the host", () => {
    let owned: Actor<Record<string, never>, { type: "BREAK" }, void> | undefined
    const reported: unknown[] = []

    function Owner() {
      owned = useActorRef(breaking, {
        reportError: (error) => reported.push(error.cause),
      })
      const failure = useSelector(owned, (snapshot) =>
        snapshot.status === "error" ? String(snapshot.error) : "ok",
      )

      return createElement("span", null, failure)
    }

    const view = render(createElement(Owner))

    expect(view.getByText("ok")).toBeTruthy()
    act(() => owned?.send({ type: "BREAK" }))
    expect(view.getByText("Error: boom")).toBeTruthy()
    expect(reported).toEqual([new Error("boom")])
  })

  it("rethrows an actor failure to the nearest error boundary and resets with a key", async () => {
    const caught: unknown[] = []
    const reported: unknown[] = []
    let owned: Actor<Record<string, never>, { type: "BREAK" }, void> | undefined

    function Owner() {
      owned = useActorRef(breaking, { reportError: (e) => reported.push(e) })
      useThrowOnError(owned)

      return createElement("span", null, "working")
    }

    const tree = (generation: number) =>
      createElement(Boundary, {
        key: generation,
        children: createElement(Owner, { key: generation }),
      })
    const view = render(tree(0), {
      onCaughtError: (error: unknown) => {
        caught.push(error)
      },
    })

    expect(view.getByText("working")).toBeTruthy()
    act(() => owned?.send({ type: "BREAK" }))
    expect(view.getByText("caught:Error: boom")).toBeTruthy()
    expect(caught).toHaveLength(1)
    // The boundary handled the failure, so the host did not also get a report.
    expect(reported).toEqual([])
    await flushMicrotasks()

    const failed = owned

    view.rerender(tree(1))
    await flushMicrotasks()
    expect(view.getByText("working")).toBeTruthy()
    expect(owned).not.toBe(failed)
    expect(owned?.getSnapshot().status).toBe("active")
  })

  it("does not throw while the actor is healthy", () => {
    const view = render(createElement(HealthyOwner))

    expect(view.getByText("fine")).toBeTruthy()
  })

  it("handles a failure while the actor starts, so the host is not also told", () => {
    const failingEntry = setup({
      types: {} as { context: Record<string, never>; input: void },
    }).createMachine({
      context: {},
      entry: () => {
        throw new Error("entry failed")
      },
    })
    const caught: unknown[] = []
    const reported: unknown[] = []

    function Owner() {
      useThrowOnError(
        useActorRef(failingEntry, { reportError: (e) => reported.push(e) }),
      )

      return createElement("span", null, "working")
    }

    const view = render(createElement(Boundary, null, createElement(Owner)), {
      onCaughtError: (error: unknown) => {
        caught.push(error)
      },
    })

    expect(view.getByText("caught:Error: entry failed")).toBeTruthy()
    expect(caught).toHaveLength(1)
    expect(reported).toEqual([])
  })

  it("keeps the failure handler while Activity hides the owner", async () => {
    const caught: unknown[] = []
    const reported: unknown[] = []
    let owned: Actor<Record<string, never>, { type: "BREAK" }, void> | undefined

    function Owner() {
      owned = useActorRef(breaking, { reportError: (e) => reported.push(e) })
      useThrowOnError(owned)

      return createElement("span", null, "working")
    }

    const tree = (mode: "visible" | "hidden") =>
      createElement(Boundary, {
        children: createElement(Activity, {
          mode,
          children: createElement(Owner),
        }),
      })
    const view = render(tree("visible"), {
      onCaughtError: (error: unknown) => {
        caught.push(error)
      },
    })

    view.rerender(tree("hidden"))
    await flushMicrotasks()
    expect(owned?.getSnapshot().status).toBe("active")
    act(() => owned?.send({ type: "BREAK" }))
    expect(owned?.getSnapshot().status).toBe("error")
    expect(reported).toEqual([])

    view.rerender(tree("visible"))
    expect(view.getByText("caught:Error: boom")).toBeTruthy()
    expect(reported).toEqual([])
  })
})
