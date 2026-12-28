import { act } from "@testing-library/react"

const captured: Array<Promise<unknown>> = []

/** Captures a promise produced by the code under test so `settle` can await it. */
export function track<T>(promise: Promise<T>): Promise<T> {
  captured.push(promise)

  return promise
}

/** Awaits every captured promise, and any they cause, inside `act`. */
export async function settle(): Promise<void> {
  await act(async () => {
    while (captured.length > 0) await Promise.all(captured.splice(0))
  })
}
