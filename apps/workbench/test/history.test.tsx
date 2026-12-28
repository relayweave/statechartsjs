// @vitest-environment jsdom
import { installFlowLayout } from "@relayweave/vitest-config/dom"
import { createElement, Profiler } from "react"
import { act, cleanup, fireEvent, render } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import App from "../src/App.js"
import { installLiveStyles, removeLiveStyles } from "./support/live-styles.js"
import {
  pendingSaveCount,
  releaseSaves,
  resetSaveDelays,
} from "./support/save-delay.js"

vi.mock(
  "../src/machines/save-delay.js",
  () => import("./support/save-delay.js"),
)

const storageKey = "relayweave.workbench.save.v1"

beforeEach(() => {
  installFlowLayout()
  installLiveStyles()
})

afterEach(async () => {
  cleanup()
  removeLiveStyles()
  await Promise.resolve()
  resetSaveDelays()
  vi.unstubAllGlobals()
  localStorage.removeItem(storageKey)
})

it("retains read-only history after live completion evicts its timeline row", async () => {
  const view = render(createElement(App))
  const submit = view.getByRole("button", { name: "Submit / continue" })
  const edit = view.getByRole("button", { name: "Edit" })

  for (let index = 0; index < 25; index += 1) {
    fireEvent.click(submit)
    fireEvent.click(edit)
  }

  fireEvent.click(submit)
  fireEvent.click(submit)

  const first =
    view.container.querySelector<HTMLButtonElement>(".timeline-entry")!

  fireEvent.click(first)
  expect(
    view.container.querySelector(".live-card .panel-title")?.textContent,
  ).toBe("HISTORY VIEW")

  expect(pendingSaveCount()).toBe(1)
  expect(localStorage.getItem(storageKey)).toBeNull()
  await act(async () => {
    releaseSaves()
    await Promise.resolve()
  })

  expect(view.container.contains(first)).toBe(false)
  expect(view.container.querySelectorAll(".timeline-entry")).toHaveLength(48)
  expect(
    view.container.querySelector(".live-card .panel-title")?.textContent,
  ).toBe("HISTORY VIEW")
  expect(
    view.getByRole("button", { name: "Send event ↗" }).hasAttribute("disabled"),
  ).toBe(true)
  const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "null")

  expect(stored).toMatchObject({ commits: 1 })

  fireEvent.click(view.getByRole("button", { name: "Return to latest ↗" }))
  expect(
    view.container.querySelector(".state-readout strong")?.textContent,
  ).toBe("complete")
})

it("switches the composer's event contract with the selected machine", () => {
  const view = render(createElement(App))

  fireEvent.change(view.getByRole("combobox", { name: "Statechart example" }), {
    target: { value: "parallel" },
  })
  fireEvent.click(view.getByRole("button", { name: "Send event ↗" }))
  expect(
    view.container.querySelector(".state-readout strong")?.textContent,
  ).toBe("quality.running · approval.approved")
})

it("runs nested review, timer/history graph paths through the real actor", () => {
  const view = render(createElement(App))
  const send = () =>
    fireEvent.click(view.getByRole("button", { name: "Send event ↗" }))
  const choose = (event: string) =>
    fireEvent.change(view.getByRole("combobox", { name: "Event" }), {
      target: { value: event },
    })

  choose("RETURN_TO_REVIEW")
  send()
  expect(
    view.container.querySelector(".state-readout strong")?.textContent,
  ).toBe("review.summary")
  choose("OPEN_NOTES")
  send()
  expect(
    view.container.querySelector(".state-readout strong")?.textContent,
  ).toBe("review.notes")
  choose("SUBMIT")
  send()
  expect(
    view.container.querySelector(".state-readout strong")?.textContent,
  ).toBe("review.notes")
  // The forbidden SUBMIT changes nothing, so it publishes no snapshot: the timeline keeps
  // OPEN_NOTES last, while the inspection records still show the forbidden decision.
  expect(
    view.container.querySelector(".timeline-entry:last-child strong")
      ?.textContent,
  ).toBe("OPEN_NOTES")
  expect(
    view.container.querySelector('[aria-label="Recent inspection records"]')
      ?.textContent,
  ).toMatch(/forbidden[^]*SUBMIT|SUBMIT[^]*forbidden/)
  choose("EDIT")
  send()
  choose("RETURN_TO_REVIEW")
  send()
  expect(
    view.container.querySelector(".state-readout strong")?.textContent,
  ).toBe("review.notes")
  expect(
    view.container.querySelector(".condition-list")?.textContent,
  ).toContain("delay 15000")
})
it("exports execution separately and rejects invalid checkpoint root context", () => {
  const view = render(createElement(App))

  fireEvent.click(view.getByRole("button", { name: "Execution checkpoint" }))
  fireEvent.click(
    view.getByRole("button", { name: "Export current execution" }),
  )

  const checkpoint = JSON.parse(
    (
      view.getByRole("textbox", {
        name: "Execution checkpoint JSON",
      }) as HTMLTextAreaElement
    ).value,
  ) as { state: { context: Record<string, unknown> } }

  checkpoint.state.context.name = 42
  fireEvent.change(
    view.getByRole("textbox", { name: "Execution checkpoint JSON" }),
    { target: { value: JSON.stringify(checkpoint) } },
  )
  fireEvent.click(
    view.getByRole("button", { name: "Validate & restore execution" }),
  )

  expect(
    view.container.querySelector(".checkpoint-panel [role=status]")
      ?.textContent,
  ).toContain("Invalid form root context")
  expect(
    view.container.querySelector(".live-card .panel-title")?.textContent,
  ).toBe("LIVE ACTOR")
})

it("requires fresh approval before restarting a different pending save", () => {
  const view = render(createElement(App))
  const click = (name: string) =>
    fireEvent.click(view.getByRole("button", { name }))
  const save = () => {
    click("Submit / continue")
    click("Submit / continue")
    click("Export current execution")
  }

  click("Execution checkpoint")
  save()
  fireEvent.click(view.getByRole("checkbox"))
  click("Reset")
  fireEvent.change(view.getByRole("textbox", { name: "Name" }), {
    target: { value: "Another draft" },
  })
  fireEvent.change(view.getByRole("textbox", { name: "Email" }), {
    target: { value: "another@example.com" },
  })
  save()
  click("Reset")
  click("Validate & restore execution")
  expect(
    view.container.querySelector(".checkpoint-panel [role=status]")
      ?.textContent,
  ).toContain("require explicit restart approval")
  expect(
    view.container.querySelector(".state-readout strong")?.textContent,
  ).toBe("editing")
})
/** Text of each row in the inspector's record list. */
const recordRows = (container: HTMLElement): string[] =>
  [
    ...container.querySelectorAll(
      '[aria-label="Recent inspection records"] > li',
    ),
  ].map((row) => row.textContent ?? "")

it("keeps pending-actor inspection out of replaced sessions and checkpoint restore", async () => {
  const committedFormRoots: string[] = []
  const view = render(
    createElement(Profiler, {
      id: "actor-session",
      onRender: () => {
        if (!document.querySelector(".form-preview")) return
        committedFormRoots.push(
          document.querySelector(".state-readout .active-id")?.textContent ??
            "",
        )
      },
      children: createElement(App),
    }),
  )
  const click = (name: string) =>
    fireEvent.click(view.getByRole("button", { name }))

  click("Execution checkpoint")
  click("Export current execution")
  const editingCheckpoint = (
    view.getByRole("textbox", {
      name: "Execution checkpoint JSON",
    }) as HTMLTextAreaElement
  ).value

  click("Submit / continue")
  click("Submit / continue")
  expect(
    view.container.querySelector(".state-readout strong")?.textContent,
  ).toBe("saving")

  click("◇ Sandbox")
  await Promise.resolve()
  expect(
    view.container.querySelector(".live-card .panel-title")?.textContent,
  ).toBe("SANDBOX ACTOR")
  // The sandbox actor starts with its own empty recorder: nothing from the replaced session.
  expect(
    view.container.querySelector(".rw-records")?.textContent,
  ).not.toContain("saving")
  expect(
    recordRows(view.container).some((row) => row.includes("stopped")),
  ).toBe(false)

  click("Submit / continue")
  click("Submit / continue")
  expect(recordRows(view.container).some((row) => row.includes("SUBMIT"))).toBe(
    true,
  )
  fireEvent.change(view.getByRole("combobox", { name: "Statechart example" }), {
    target: { value: "parallel" },
  })
  click("● Live")
  fireEvent.change(view.getByRole("combobox", { name: "Statechart example" }), {
    target: { value: "form" },
  })
  click("Provider-free local")
  fireEvent.change(
    view.getByRole("textbox", { name: "Execution checkpoint JSON" }),
    { target: { value: editingCheckpoint } },
  )
  click("Validate & restore execution")

  expect(
    view.container.querySelector(".checkpoint-panel [role=status]")
      ?.textContent,
  ).toContain("Checkpoint restored")
  expect(
    view.container.querySelector(".state-readout strong")?.textContent,
  ).toBe("editing")
  expect(
    view.container.querySelector(".rw-records")?.textContent,
  ).not.toContain("saving")
  expect(
    view.container.querySelector(".timeline-entry:last-child strong")
      ?.textContent,
  ).toBe("Execution restored")

  expect(pendingSaveCount()).toBe(0)
  await act(async () => {
    releaseSaves()
    await Promise.resolve()
  })
  expect(localStorage.getItem(storageKey)).toBeNull()
  expect(new Set(committedFormRoots)).toEqual(new Set(["application"]))
})
