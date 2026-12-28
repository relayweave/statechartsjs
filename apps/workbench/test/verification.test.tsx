// @vitest-environment jsdom
import { installFlowLayout } from "@relayweave/vitest-config/dom"
import { installLiveStyles, removeLiveStyles } from "./support/live-styles.js"
import {
  ExplorerRuntimeContext,
  layoutGraph,
} from "@relayweave/statecharts-explorer/ui"
import { createElement, type ReactElement } from "react"
import { checkMachine } from "@relayweave/statecharts/verification"
import { setup } from "@relayweave/statecharts"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import App from "../src/App.js"
import { settle, track } from "./support/tracked.js"

vi.mock("@relayweave/statecharts/verification", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@relayweave/statecharts/verification")
    >()

  return {
    ...actual,
    checkMachine: (...args: Parameters<typeof actual.checkMachine>) =>
      track(actual.checkMachine(...args)),
  }
})
const warnings: string[] = []
const runtime = {
  frames: undefined,
  warn: (message: string) => warnings.push(message),
  layout: (...args: Parameters<typeof layoutGraph>) =>
    track(layoutGraph(...args)),
}
const withTrackedLayout = (element: ReactElement) =>
  createElement(ExplorerRuntimeContext.Provider, { value: runtime }, element)
const storageKey = "relayweave.workbench.save.v1"

beforeEach(() => {
  installFlowLayout()
  installLiveStyles()
})
afterEach(() => {
  cleanup()
  removeLiveStyles()
  vi.unstubAllGlobals()
  localStorage.removeItem(storageKey)
})

it("runs the isolated review/save verifier and keeps trace navigation read-only", async () => {
  const view = render(withTrackedLayout(createElement(App)))

  fireEvent.click(screen.getByRole("button", { name: "Verification" }))
  fireEvent.click(screen.getByRole("button", { name: "Run broken-rule demo" }))

  await settle()
  expect(screen.getByText("VIOLATED")).toBeTruthy()
  expect(screen.getByText(/Review\/save · broken email guard/)).toBeTruthy()
  await settle()
  expect(
    view.container.querySelector('[aria-label="Verification artifact graph"]'),
  ).toBeTruthy()
  expect(warnings).toEqual([])
  expect(
    view.container.querySelector(".verification-view")?.textContent,
  ).toMatch(/Saving requires a valid email/)

  const commits = localStorage.getItem(storageKey)

  fireEvent.click(screen.getByRole("button", { name: "Next frame" }))
  expect(
    screen.getByTestId("verification-frame-position").textContent,
  ).toContain("operation")
  expect(localStorage.getItem(storageKey)).toBe(commits)
  expect(
    view.container.querySelector(".live-card .panel-title")?.textContent,
  ).toBe("LIVE ACTOR")
  expect(
    (screen.getByRole("button", { name: "Send event ↗" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false)

  fireEvent.click(
    screen.getByRole("button", { name: "Close verification view" }),
  )
  expect(
    view.container.querySelector(".live-card .panel-title")?.textContent,
  ).toBe("LIVE ACTOR")
})

it("shows actionable parser errors for invalid report JSON", () => {
  render(withTrackedLayout(createElement(App)))
  fireEvent.click(screen.getByRole("button", { name: "Verification" }))
  fireEvent.change(
    screen.getByRole("textbox", { name: "Verification report JSON" }),
    { target: { value: "{not json" } },
  )
  fireEvent.click(
    screen.getByRole("button", { name: "Validate & view report" }),
  )
  expect(screen.getByRole("alert").textContent).toMatch(
    /JSON|Unexpected|invalid/i,
  )
})

it("imports and selects reports from a CLI envelope as inert trace history", async () => {
  const machine = setup({
    types: {} as { context: { count: number }; events: { type: "GO" } },
  }).createMachine({
    id: "imported-check",
    initial: "idle",
    context: { count: 0 },
    states: { idle: { on: { GO: "done" } }, done: { type: "final" } },
  })
  const report = await checkMachine(machine, {
    name: "Imported report",
    events: [{ type: "GO" }],
    invariants: { "Stay active": (snapshot) => snapshot.status === "active" },
    bounds: { depth: 1, executions: 8 },
  })
  const envelope = JSON.stringify({
    version: 1,
    reports: [report, { ...report, name: "Second report" }],
  })
  const view = render(withTrackedLayout(createElement(App)))

  fireEvent.click(screen.getByRole("button", { name: "Verification" }))
  fireEvent.change(
    screen.getByRole("textbox", { name: "Verification report JSON" }),
    { target: { value: envelope } },
  )
  fireEvent.click(
    screen.getByRole("button", { name: "Validate & view report" }),
  )

  expect(
    screen.getByRole("combobox", { name: "Select verification report" }),
  ).toBeTruthy()
  fireEvent.change(
    screen.getByRole("combobox", { name: "Select verification report" }),
    { target: { value: "1" } },
  )
  expect(
    view.container.querySelector(".verification-view .panel-subtitle")
      ?.textContent,
  ).toContain("Second report")
  await settle()
  expect(screen.getByTestId("verification-frame-position")).toBeTruthy()
  const before = localStorage.getItem(storageKey)
  const next = screen.queryByRole("button", { name: "Next frame" })

  if (next && !(next as HTMLButtonElement).disabled) fireEvent.click(next)
  expect(localStorage.getItem(storageKey)).toBe(before)
  expect(
    view.container.querySelector(".live-card .panel-title")?.textContent,
  ).toBe("LIVE ACTOR")
})
