// @vitest-environment jsdom
import { installFlowLayout } from "@relayweave/vitest-config/dom"
import { installLiveStyles, removeLiveStyles } from "./support/live-styles.js"
import { act, cleanup, render, screen, within } from "@testing-library/react"
import {
  ExplorerRuntimeContext,
  layoutGraph,
  type ExplorerSource,
} from "@relayweave/statecharts-explorer/ui"
import { createElement } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { Workbench } from "../src/Workbench.js"
import { settle } from "./support/tracked.js"

vi.mock("@relayweave/statecharts-explorer/ui", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@relayweave/statecharts-explorer/ui")>()
  const { track } = await import("./support/tracked.js")

  return {
    ...actual,
    layoutGraph: (...args: Parameters<typeof actual.layoutGraph>) =>
      track(actual.layoutGraph(...args)),
  }
})
vi.mock("../src/explorer-source.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/explorer-source.js")>()
  const { track } = await import("./support/tracked.js")

  return {
    ...actual,
    createWorkbenchExplorerSource: (
      ...args: Parameters<typeof actual.createWorkbenchExplorerSource>
    ): ExplorerSource => {
      const source = actual.createWorkbenchExplorerSource(...args)

      return {
        ...source,
        loadSession: (signal) => track(source.loadSession(signal)),
        loadCatalog: (signal) => track(source.loadCatalog(signal)),
        loadMachine: (key, signal) => track(source.loadMachine(key, signal)),
      }
    },
  }
})

/** Frames are requested only by playback, which this test never starts. */
const frames = { request: () => undefined }

function renderWorkbench() {
  return render(
    createElement(
      ExplorerRuntimeContext.Provider,
      { value: { frames, layout: layoutGraph } },
      createElement(Workbench, { version: "test" }),
    ),
  )
}

beforeEach(() => {
  installFlowLayout()
  installLiveStyles()
  window.history.replaceState(null, "", "/")
})

afterEach(() => {
  cleanup()
  removeLiveStyles()
  vi.unstubAllGlobals()
})

it("opens the explorer on the example machines and keeps live tooling one route away", async () => {
  await import("../src/App.js")
  renderWorkbench()
  await settle()

  const catalogue = screen.getByRole("complementary", { name: "Machines" })
  const application = within(catalogue).getByRole("button", {
    name: /application/,
  })

  expect(application.getAttribute("aria-current")).toBe("page")
  expect(
    within(catalogue).getByRole("button", { name: /release/ }),
  ).toBeTruthy()
  expect(window.location.search).toContain("machine=application")

  const flows = screen.getByRole("complementary", { name: "Flows" })

  expect(within(flows).getByRole("button", { name: /Happy path/ })).toBeTruthy()
  expect(
    within(flows).getByRole("button", {
      name: /Recover after RESET in summary/,
    }),
  ).toBeTruthy()

  const live = screen.getByRole("link", { name: /Live session/ })

  expect(live.getAttribute("href")).toBe("#/live")

  await act(async () => {
    window.location.hash = "#/live"
    window.dispatchEvent(new HashChangeEvent("hashchange"))
  })

  expect(screen.getByRole("button", { name: "Submit / continue" })).toBeTruthy()
  expect(screen.queryByRole("complementary", { name: "Machines" })).toBeNull()

  await act(async () => {
    window.location.hash = "#/"
    window.dispatchEvent(new HashChangeEvent("hashchange"))
  })
  await settle()

  expect(screen.getByRole("complementary", { name: "Machines" })).toBeTruthy()
})
