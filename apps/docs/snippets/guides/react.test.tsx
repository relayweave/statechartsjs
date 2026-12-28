// @vitest-environment jsdom
import { createActor, createMachine } from "@relayweave/statecharts"
import {
  useActorRef,
  useMachine,
  useSelector,
} from "@relayweave/statecharts-react"
import { act, cleanup, fireEvent, render } from "@testing-library/react"
import { Profiler, StrictMode, useEffect } from "react"
import { hydrateRoot } from "react-dom/client"
import type { Root } from "react-dom/client"
import { renderToString } from "react-dom/server"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import {
  GuardedScreen,
  Hideable,
  Limited,
  StatusLine,
  flaky,
  Parity,
  RestoredStepper,
  Stepper,
  SteppedPanel,
  Summary,
  renderOnServer,
  stepper,
} from "./react"
import type { StepperActor } from "./react"

let titleWrites: string[] = []

beforeEach(() => {
  titleWrites = []
  document.title = ""
  vi.spyOn(document, "title", "set").mockImplementation((value) => {
    titleWrites.push(value)
  })
})

afterEach(cleanup)

/** Lets queued microtasks (React's deferred actor stop) run. */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
  })
}

test("useMachine renders the snapshot and sends typed events", () => {
  const view = render(<Stepper label="Counter" />)

  expect(view.getByRole("heading").textContent).toBe("Counter")
  expect(view.getByRole("status").textContent).toBe("0")

  const reset = view.getByText("Reset") as HTMLButtonElement

  // snapshot.can() disables Reset while the guard would reject it.
  expect(reset.disabled).toBe(true)

  fireEvent.click(view.getByText("Add"))
  fireEvent.click(view.getByText("Add"))
  expect(view.getByRole("status").textContent).toBe("2")
  expect(reset.disabled).toBe(false)

  fireEvent.click(reset)
  expect(view.getByRole("status").textContent).toBe("0")
})

test("the owned actor starts after commit, and options apply once", () => {
  const view = render(<Stepper label="First" />)

  expect(titleWrites).toEqual(["Stepper: First"])

  view.rerender(<Stepper label="Second" />)
  expect(view.getByRole("heading").textContent).toBe("First")
  expect(titleWrites).toEqual(["Stepper: First"])
})

test("a new key creates a new actor with new input", () => {
  const view = render(<Stepper key="a" label="First" />)

  fireEvent.click(view.getByText("Add"))
  view.rerender(<Stepper key="b" label="Second" />)

  expect(view.getByRole("heading").textContent).toBe("Second")
  expect(view.getByRole("status").textContent).toBe("0")
  expect(titleWrites).toEqual(["Stepper: First", "Stepper: Second"])
})

function SummaryProbe({ actor }: { actor: StepperActor }) {
  // Without a comparison, a new object every time means a render every time.
  const summary = useSelector(actor, (snapshot) => ({
    count: snapshot.context.count,
  }))

  return <p>{summary.count}</p>
}

test("selector equality limits re-renders to real changes", () => {
  const renders = { summary: 0, compared: 0, parity: 0 }
  const actors: StepperActor[] = []

  function Host() {
    const actor = useActorRef(stepper, { input: { label: "S" } })

    actors[0] = actor

    return (
      <>
        <Profiler id="summary" onRender={() => renders.summary++}>
          <SummaryProbe actor={actor} />
        </Profiler>
        <Profiler id="compared" onRender={() => renders.compared++}>
          <Summary actor={actor} />
        </Profiler>
        <Profiler id="parity" onRender={() => renders.parity++}>
          <Parity actor={actor} />
        </Profiler>
      </>
    )
  }

  render(<Host />)
  const actor = actors[0]!

  // The actor starts after the first commit, which publishes one snapshot.
  const base = { ...renders }

  // RESET is ignored at count 0: nothing is published, so nothing re-renders.
  act(() => actor.send({ type: "RESET" }))
  expect(renders).toEqual(base)

  // Adding 0 publishes a new snapshot with an equal selection: only the
  // selector without a comparison renders again.
  act(() => actor.send({ type: "ADD", amount: 0 }))
  expect(renders.summary).toBe(base.summary + 1)
  expect(renders.compared).toBe(base.compared)
  expect(renders.parity).toBe(base.parity)

  act(() => actor.send({ type: "ADD", amount: 2 })) // even -> even
  expect(renders.parity).toBe(base.parity)
  act(() => actor.send({ type: "ADD", amount: 1 })) // even -> odd
  expect(renders.parity).toBe(base.parity + 1)
})

test("useMachine re-renders when a snapshot is published, not for an ignored event", () => {
  let renders = 0
  let send:
    | ((event: { type: "RESET" } | { type: "ADD"; amount: number }) => void)
    | undefined

  function Probe() {
    const [snapshot, sendEvent] = useMachine(stepper, {
      input: { label: "M" },
    })

    renders++
    send = sendEvent

    return <output>{snapshot.context.count}</output>
  }

  const view = render(<Probe />)
  const base = renders

  // RESET is ignored at count 0, so the snapshot stays and nothing renders.
  act(() => send?.({ type: "RESET" }))
  expect(renders).toBe(base)

  act(() => send?.({ type: "ADD", amount: 1 }))
  expect(renders).toBe(base + 1)
  expect(view.getByRole("status").textContent).toBe("1")
})

test("a custom compare keeps an object selection stable", () => {
  let summaryRenders = 0
  const actor = createActor(stepper, { input: { label: "P" } }).start()
  const view = render(
    <Profiler id="summary" onRender={() => summaryRenders++}>
      <Summary actor={actor} />
    </Profiler>,
  )
  const base = summaryRenders

  // A new snapshot with an equal selection does not render again.
  act(() => actor.send({ type: "ADD", amount: 0 }))
  expect(actor.getSnapshot().context.count).toBe(0)
  expect(summaryRenders).toBe(base)

  act(() => actor.send({ type: "ADD", amount: 1 }))
  expect(summaryRenders).toBe(base + 1)
  expect(view.getByText("P: 1")).toBeTruthy()
  actor.stop()
})

test("a panel shares one actor between selectors and event handlers", () => {
  const view = render(<SteppedPanel label="Panel" />)

  expect(view.getByText("Panel: 0")).toBeTruthy()
  expect(view.getByText("even")).toBeTruthy()
  fireEvent.click(view.getByText("Add"))
  expect(view.getByText("Panel: 1")).toBeTruthy()
  expect(view.getByText("odd")).toBeTruthy()
})

test("useSelector subscribes to a borrowed actor without owning it", () => {
  const actor = createActor(stepper, { input: { label: "B" } }).start()

  function Count() {
    return <output>{useSelector(actor, (s) => s.context.count)}</output>
  }

  const view = render(<Count />)

  act(() => actor.send({ type: "ADD", amount: 3 }))
  expect(view.getByRole("status").textContent).toBe("3")

  view.unmount()
  expect(actor.getSnapshot().status).toBe("active")
  actor.stop()
})

test("rendering on the server reads the snapshot and starts nothing", () => {
  const html = renderOnServer("Server")

  expect(html).toContain("Server")
  expect(html).toContain("0</output>")
  expect(titleWrites).toEqual([])
})

test("hydration starts the actor once the component has committed", async () => {
  const container = document.createElement("div")

  document.body.append(container)
  container.innerHTML = renderOnServer("Server")
  expect(titleWrites).toEqual([])

  let root!: Root

  await act(async () => {
    root = hydrateRoot(container, <Stepper label="Server" />)
  })

  expect(titleWrites).toEqual(["Stepper: Server"])
  act(() => root.unmount())
  container.remove()
})

test("StrictMode replays effects without starting the machine twice", async () => {
  const view = render(
    <StrictMode>
      <Stepper label="Strict" />
    </StrictMode>,
  )

  expect(titleWrites).toEqual(["Stepper: Strict"])
  fireEvent.click(view.getByText("Add"))
  expect(view.getByRole("status").textContent).toBe("1")
  await flush()
  fireEvent.click(view.getByText("Add"))
  expect(view.getByRole("status").textContent).toBe("2")
})

test("a hidden Activity keeps its actor and its state", async () => {
  const view = render(<Hideable visible />)

  fireEvent.click(view.getByText("Add"))
  fireEvent.click(view.getByText("Add"))

  view.rerender(<Hideable visible={false} />)
  await flush()
  view.rerender(<Hideable visible />)

  expect(view.getByRole("status").textContent).toBe("2")
  expect(titleWrites).toEqual(["Stepper: Hideable"])
})

test("unmounting stops an owned actor, and a new key with a new machine replaces it", async () => {
  const seen: StepperActor[] = []

  function Probe({ machine }: { machine: typeof stepper }) {
    seen.push(useActorRef(machine, { input: { label: "P" } }))

    return null
  }

  const replacement = stepper.provide({})
  const view = render(<Probe key="a" machine={stepper} />)
  const first = seen[0]!

  expect(first.getSnapshot().status).toBe("active")

  view.rerender(<Probe key="b" machine={replacement} />)
  await flush()

  const second = seen.at(-1)!

  expect(second).not.toBe(first)
  expect(first.getSnapshot().status).toBe("stopped")
  expect(second.getSnapshot().status).toBe("active")

  view.unmount()
  await flush()
  expect(second.getSnapshot().status).toBe("stopped")
})

function checkpointAt(count: number) {
  const original = createActor(stepper, { input: { label: "Saved" } }).start()

  original.send({ type: "ADD", amount: count })
  const checkpoint = original.getPersistedSnapshot()

  original.stop()
  titleWrites = []

  return checkpoint
}

test("a restored component resumes from the checkpoint without replaying entry", async () => {
  const checkpoint = checkpointAt(5)
  const view = render(
    <StrictMode>
      <RestoredStepper checkpoint={checkpoint} />
    </StrictMode>,
  )

  expect(view.getByRole("status").textContent).toBe("5")
  expect(titleWrites).toEqual([])
  view.unmount()
  await flush()
})

test("server rendering a restored component shows the checkpoint", () => {
  const checkpoint = checkpointAt(7)

  expect(renderToString(<RestoredStepper checkpoint={checkpoint} />)).toContain(
    "7</output>",
  )
  expect(titleWrites).toEqual([])
})

test("the context decoder rejects a tampered checkpoint", () => {
  const tampered = structuredClone(checkpointAt(1)) as unknown as {
    state: { context: { count: unknown } }
  }

  tampered.state.context.count = "lots"
  expect(() =>
    renderToString(<RestoredStepper checkpoint={tampered} />),
  ).toThrow(/invalid stepper context/)
})

test("a machine created in the render body keeps its first actor and warns once", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const seen: StepperActor[] = []

  function Inline() {
    seen.push(useActorRef(stepper.provide({}), { input: { label: "I" } }))

    return null
  }

  const view = render(<Inline />)

  view.rerender(<Inline />)
  await flush()
  expect(new Set(seen).size).toBe(1)
  expect(warn).toHaveBeenCalledTimes(1)
  expect(String(warn.mock.calls[0]?.[0])).toMatch(/module scope/)
  view.unmount()
  await flush()
  warn.mockRestore()
})

function InlineStepper() {
  const [snapshot, send] = useMachine(stepper.provide({}), {
    input: { label: "I" },
  })

  return (
    <button onClick={() => send({ type: "ADD", amount: 1 })}>
      {snapshot.context.count}
    </button>
  )
}

test("useMachine with a machine created in the body renders without a loop", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

  const view = render(<InlineStepper />)

  fireEvent.click(view.getByRole("button"))
  expect(view.getByRole("button").textContent).toBe("1")
  warn.mockRestore()
})

test("a machine built once per component keeps state and is replaced by a new key", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const view = render(<Limited key="a" max={2} />)

  fireEvent.click(view.getByRole("button"))
  expect(view.getByRole("button").textContent).toBe("1 of 2")
  view.rerender(<Limited key="a" max={2} />)
  expect(view.getByRole("button").textContent).toBe("1 of 2")
  fireEvent.click(view.getByRole("button"))
  expect((view.getByRole("button") as HTMLButtonElement).disabled).toBe(true)

  view.rerender(<Limited key="b" max={5} />)
  expect(view.getByRole("button").textContent).toBe("0 of 5")
  expect(warn).not.toHaveBeenCalled()
  warn.mockRestore()
})

test("a failed actor is visible through status, and useThrowOnError reaches a boundary", async () => {
  const reported: unknown[] = []
  const caught: unknown[] = []
  const actor = createActor(flaky, {
    reportError: (error) => reported.push(error.cause),
  }).start()
  const status = render(<StatusLine actor={actor} />)

  expect(status.getByText("running")).toBeTruthy()
  act(() => actor.send({ type: "BREAK" }))
  expect(status.getByText("Error: the machine broke")).toBeTruthy()
  expect(reported).toHaveLength(1)
  status.unmount()

  const view = render(<GuardedScreen />, {
    onCaughtError: (error: unknown) => {
      caught.push(error)
    },
  })

  fireEvent.click(view.getByText("Break"))
  expect(view.getByText(/Failed: Error: the machine broke/)).toBeTruthy()
  expect(caught).toHaveLength(1)
  // A boundary reset mounts a new actor.
  fireEvent.click(view.getByText(/Try again/))
  await flush()
  expect(view.getByText("Break")).toBeTruthy()
})

test("a checkpoint cannot be captured from a machine without a version", () => {
  const actor = createActor(createMachine({})).start()

  expect(() => actor.getPersistedSnapshot()).toThrow(/machine.version/)
  actor.stop()
})

function Child({ actor }: { actor: StepperActor }) {
  // Child effects run before the owner's start effect.
  useEffect(() => {
    actor.send({ type: "ADD", amount: 3 })
  }, [actor])

  return null
}

test("an event sent by a child effect before the owner starts the actor is queued and delivered", async () => {
  const seen: number[] = []

  function Owner() {
    const actor = useActorRef(stepper, { input: { label: "Early" } })
    const count = useSelector(actor, (snapshot) => snapshot.context.count)

    seen.push(count)

    return <Child actor={actor} />
  }

  render(<Owner />)
  await flush()
  expect(seen.at(0)).toBe(0)
  expect(seen.at(-1)).toBe(3)
})

/** `ActorFrom` keeps the machine's state paths, so a borrowed actor is as strict as an owned one. */
export function checkedStatePaths(actor: StepperActor): void {
  useSelector(actor, (snapshot) => snapshot.matches("counting"))
  // @ts-expect-error "nonexistent" is not a state of the stepper
  useSelector(actor, (snapshot) => snapshot.matches("nonexistent"))
}
