// @vitest-environment jsdom
import { assign, createActor, createMachine } from "@relayweave/statecharts"
import type { Actor } from "@relayweave/statecharts"
import {
  useActorRef,
  useMachine,
  useSelector,
} from "@relayweave/statecharts-react"
import { act, cleanup, render } from "@testing-library/react"
import { useEffect } from "react"
import { afterEach, expect, test, vi } from "vitest"

afterEach(cleanup)

type Input = { readonly label: string }

test("useActorRef: one actor per machine, options read once, started after commit", async () => {
  const entries: string[] = []
  const logged = createMachine(
    {
      id: "logged",
      context: ({ input }: { input: Input }) => ({ label: input.label }),
      entry: "entered",
      initial: "on",
      states: { on: {} },
    } as never,
    { actions: { entered: () => entries.push("entered") } } as never,
  ) as never
  const actors: Actor<{ label: string }, never, Input>[] = []

  function View({ label }: { label: string }) {
    const actor = useActorRef(logged, { input: { label } }) as never

    actors.push(actor)
    // Render has not started the actor.
    entries.push(`render:${entries.length}`)

    return null
  }

  const view = render(<View label="first" />)

  expect(entries).toEqual(["render:0", "entered"])
  view.rerender(<View label="second" />)
  expect(new Set(actors).size).toBe(1)
  expect(actors[0]!.getSnapshot().context).toEqual({ label: "first" })
  view.unmount()
  await act(async () => {})
  expect(actors[0]!.getSnapshot().status).toBe("stopped")
})

test("useActorRef: a new key with a new machine replaces and stops the old actor", async () => {
  const first = createMachine({
    id: "a",
    initial: "x",
    states: { x: {} },
  } as never)
  const second = createMachine({
    id: "b",
    initial: "y",
    states: { y: {} },
  } as never)
  const seen: Actor[] = []

  function View({ which }: { which: typeof first }) {
    seen.push(useActorRef(which as never) as never)

    return null
  }

  const view = render(<View key="a" which={first} />)

  view.rerender(<View key="b" which={second} />)
  await act(async () => {})
  expect(seen[0]).not.toBe(seen.at(-1))
  expect(seen[0]!.getSnapshot().status).toBe("stopped")
  expect(seen.at(-1)!.getSnapshot().status).toBe("active")
})

test("useSelector borrows an actor: custom equality limits renders and unmount keeps it running", async () => {
  const toggle = createMachine({
    id: "t",
    context: { n: 0 },
    initial: "a",
    states: { a: { on: { TICK: { actions: [] } } } },
  } as never)
  const actor = createActor(toggle as never).start()
  let renders = 0

  function View() {
    useSelector(
      actor as never,
      (snapshot: { value: unknown }) => snapshot.value,
      () => true,
    )
    renders++

    return null
  }

  const view = render(<View />)
  const before = renders

  await act(async () => actor.send({ type: "TICK" } as never))
  expect(renders).toBe(before)
  view.unmount()
  expect(actor.getSnapshot().status).toBe("active")
  actor.stop()
})

test("useSelector re-renders when the selection changes under the default Object.is", async () => {
  const machine = createMachine({
    id: "s",
    initial: "a",
    states: { a: { on: { GO: "b" } }, b: {} },
  } as never)
  const actor = createActor(machine as never).start()
  const values: unknown[] = []

  function View() {
    values.push(
      useSelector(
        actor as never,
        (snapshot: { value: unknown }) => snapshot.value,
      ),
    )

    return null
  }

  render(<View />)
  await act(async () => actor.send({ type: "GO" } as never))
  expect(values.at(0)).toBe("a")
  expect(values.at(-1)).toBe("b")
  actor.stop()
})

test("useMachine returns the snapshot, a send function and the actor", async () => {
  let result:
    | readonly [{ value: unknown }, (event: never) => void, Actor]
    | undefined
  const toggle = createMachine({
    id: "m",
    initial: "off",
    states: { off: { on: { FLIP: "on" } }, on: {} },
  } as never)

  function View() {
    result = useMachine(toggle as never) as never

    return null
  }

  render(<View />)
  expect(result![0].value).toBe("off")
  await act(async () => result![1]({ type: "FLIP" } as never))
  expect(result![0].value).toBe("on")
  expect(result![2].getSnapshot().value).toBe("on")
})

function Child({
  owned,
}: {
  owned: Actor<{ count: number }, { type: "ADD" }>
}) {
  // Child effects run before the owner's start effect.
  useEffect(() => {
    owned.send({ type: "ADD" })
  }, [owned])

  return null
}

test("useActorRef: events sent before the start effect are queued, not dropped", async () => {
  const counter = createMachine<{ count: number }>({
    id: "queued",
    context: { count: 0 },
    on: {
      ADD: { actions: assign(({ context }) => ({ count: context.count + 1 })) },
    },
  })
  let seen = -1

  function Owner() {
    const actor = useActorRef(counter)

    seen = useSelector(actor, (snapshot) => snapshot.context.count)

    return <Child owned={actor} />
  }

  render(<Owner />)
  await act(async () => {})
  expect(seen).toBe(1)
})

test("useActorRef: a different machine object on a later render is ignored and warned about once", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const seen: Actor[] = []

  function View() {
    seen.push(
      useActorRef(
        createMachine({
          id: "inline",
          initial: "x",
          states: { x: {} },
        } as never) as never,
      ) as never,
    )

    return null
  }

  const view = render(<View />)

  view.rerender(<View />)
  view.rerender(<View />)
  expect(new Set(seen).size).toBe(1)
  expect(warn).toHaveBeenCalledTimes(1)
  warn.mockRestore()
})

test("useActorRef: an options function is called once, when the actor is created", () => {
  const machine = createMachine({
    id: "lazy",
    context: ({ input }: { input: { n: number } }) => ({ n: input.n }),
    initial: "x",
    states: { x: {} },
  } as never)
  let calls = 0

  function View() {
    useActorRef(
      machine as never,
      (() => {
        calls++

        return { input: { n: 1 } }
      }) as never,
    )

    return null
  }

  const view = render(<View />)

  view.rerender(<View />)
  expect(calls).toBe(1)
})
