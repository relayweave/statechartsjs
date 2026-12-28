// @vitest-environment jsdom
import { createActor } from "@relayweave/statecharts"
import { act, cleanup, fireEvent, render } from "@testing-library/react"
import { StrictMode } from "react"
import { hydrateRoot } from "react-dom/client"
import type { Root } from "react-dom/client"
import { renderToString } from "react-dom/server"
import { afterEach, expect, test, vi } from "vitest"
import { draftMachine } from "./persist-and-resume"
import { DraftScreen, draftKey } from "./persist-and-resume-react"

class MemoryStorage {
  readonly items = new Map<string, string>()
  reads = 0
  getItem(key: string): string | null {
    this.reads += 1

    return this.items.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value)
  }
  removeItem(key: string): void {
    this.items.delete(key)
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function savedDraft(title: string): string {
  const actor = createActor(draftMachine).start()

  actor.send({ type: "EDIT", title })
  const saved = JSON.stringify(actor.getPersistedSnapshot())

  actor.stop()

  return saved
}

function storedTitle(storage: MemoryStorage): unknown {
  const saved = storage.items.get(draftKey)

  return saved === undefined
    ? undefined
    : (JSON.parse(saved) as { state: { context: { title: string } } }).state
        .context.title
}

test("a stored checkpoint is parsed once, restored, and kept current", () => {
  const storage = new MemoryStorage()
  const parse = vi.spyOn(JSON, "parse")

  storage.items.set(draftKey, savedDraft("Saved title"))
  const view = render(
    <StrictMode>
      <DraftScreen storage={storage} />
    </StrictMode>,
  )
  const input = view.getByRole("textbox") as HTMLInputElement

  expect(input.value).toBe("Saved title")
  // StrictMode runs initializers twice in development; renders add none.
  const parses = parse.mock.calls.length

  fireEvent.change(input, { target: { value: "Edited" } })
  fireEvent.change(input, { target: { value: "Edited again" } })
  expect(parse.mock.calls.length).toBe(parses)
  expect(storage.reads).toBeLessThanOrEqual(2)
  expect(storedTitle(storage)).toBe("Edited again")
})

test("without a stored checkpoint the editor starts fresh", () => {
  const storage = new MemoryStorage()
  const view = render(<DraftScreen storage={storage} />)

  expect((view.getByRole("textbox") as HTMLInputElement).value).toBe("")
})

test("server rendering never reads storage, and hydrating a restored draft reports no mismatch", async () => {
  const storage = new MemoryStorage()
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})

  storage.items.set(draftKey, savedDraft("From storage"))
  const html = renderToString(<DraftScreen storage={storage} />)

  expect(html).toContain("Loading the draft")
  expect(storage.reads).toBe(0)

  const container = document.createElement("div")

  document.body.append(container)
  container.innerHTML = html
  let root!: Root

  await act(async () => {
    root = hydrateRoot(container, <DraftScreen storage={storage} />)
  })
  expect((container.querySelector("input") as HTMLInputElement).value).toBe(
    "From storage",
  )
  expect(errors).not.toHaveBeenCalled()
  act(() => root.unmount())
  container.remove()
})

test("a checkpoint that fails to restore shows the boundary, and discarding it starts fresh", () => {
  const storage = new MemoryStorage()
  const caught: unknown[] = []
  const tampered = JSON.parse(savedDraft("x")) as {
    state: { context: { title: unknown } }
  }

  tampered.state.context.title = 42
  storage.items.set(draftKey, JSON.stringify(tampered))

  const view = render(<DraftScreen storage={storage} />, {
    onCaughtError: (error: unknown) => {
      caught.push(error)
    },
  })

  expect(caught).toHaveLength(1)
  expect(String(caught[0])).toMatch(/Invalid draft context/)
  fireEvent.click(view.getByText(/Discard it/))
  // The tampered checkpoint is gone; the new editor stores its own fresh one.
  expect(storedTitle(storage)).toBe("")
  expect((view.getByRole("textbox") as HTMLInputElement).value).toBe("")
})
