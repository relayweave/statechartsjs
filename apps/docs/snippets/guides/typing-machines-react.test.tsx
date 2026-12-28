// @vitest-environment jsdom
import { useMachine, useSelector } from "@relayweave/statecharts-react"
import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, expectTypeOf, test } from "vitest"
import { lamp } from "./typing-machines"

afterEach(cleanup)

test("the snapshots React hooks return carry the machine's state paths", () => {
  const { result } = renderHook(() => {
    const [snapshot, send, actor] = useMachine(lamp)
    const dim = useSelector(actor, (value) => value.matches("on.dim"))

    // @ts-expect-error a bare child name is not a state path
    snapshot.matches("dim")

    return { snapshot, send, dim }
  })

  expect(result.current.snapshot.matches("off")).toBe(true)
  act(() => {
    result.current.send({ type: "TOGGLE" })
    result.current.send({ type: "DIM" })
  })
  expect(result.current.snapshot.matches("on.dim")).toBe(true)
  expect(result.current.dim).toBe(true)
  expectTypeOf(result.current.snapshot.matches)
    .parameter(0)
    .toExtend<string | Readonly<Record<string, unknown>>>()
})
