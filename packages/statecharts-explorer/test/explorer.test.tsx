// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { createMachine } from "@relayweave/statecharts"
import { afterEach, expect, it, vi } from "vitest"
import { recordScenario } from "@relayweave/statecharts/verification"
import { buildExplorerMachine, transitionCoverage } from "../src/index.js"
import type { ExplorerCatalog, ExplorerMachine } from "../src/index.js"
import { Explorer, createHttpExplorerSource } from "../src/ui/Explorer.js"
import type { ExplorerSource } from "../src/ui/Explorer.js"
import { InertResizeObserver } from "@relayweave/vitest-config/dom"
import {
  createTestRuntime,
  deferred,
  trackedSource,
} from "./support/runtime.js"

globalThis.ResizeObserver = InertResizeObserver

const model = createMachine({
  id: "checkout",
  initial: "cart",
  states: {
    cart: { on: { SUBMIT: "paying" } },
    paying: { on: { PAID: "complete", CANCEL: "cancelled" } },
    complete: { type: "final" },
    cancelled: { type: "final" },
  },
})
const entry = {
  key: "checkout",
  name: "checkout",
  file: "src/shop/checkout.machine.ts",
  dir: "shop",
  line: 1,
  stateCount: 4,
  scenarioCount: 0,
}
const machine: ExplorerMachine = buildExplorerMachine(
  entry,
  model.getGraph(),
  [],
  { disruptionEvents: ["CANCEL"], endings: {} },
)
const catalog: ExplorerCatalog = {
  version: 1,
  root: "./src",
  pattern: "src/**/*.machine.ts",
  machines: [entry],
  scenarioErrors: [],
}

afterEach(() => {
  cleanup()
  window.history.replaceState(null, "", "/")
})

// Machine buttons live in the catalogue; the header's file button repeats the name.
const machineButton = (name: RegExp) =>
  within(screen.getByRole("complementary", { name: "Machines" })).getByRole(
    "button",
    { name },
  )

function mount(
  overrides: Partial<ExplorerSource> = {},
  loaded: ExplorerMachine | Promise<ExplorerMachine> = machine,
  loadedCatalog: ExplorerCatalog = catalog,
) {
  const runtime = createTestRuntime()

  render(
    runtime.provide(
      <Explorer
        source={trackedSource(runtime, loadedCatalog, loaded, overrides)}
      />,
    ),
  )

  return runtime
}

const click = async (
  runtime: ReturnType<typeof createTestRuntime>,
  element: HTMLElement,
) => {
  fireEvent.click(element)
  await runtime.settle()
}

it("groups the catalogue, searches file paths, selects a machine's first path, and synchronizes its URL", async () => {
  const runtime = mount()

  await runtime.settle()
  const search = screen.getByRole("textbox", { name: "Search machines" })

  expect(
    screen.getByRole("button", { name: /shop/ }).getAttribute("aria-expanded"),
  ).toBe("true")
  fireEvent.change(search, { target: { value: "shop/checkout" } })
  await click(runtime, machineButton(/checkout/))
  expect(window.location.search).toContain("machine=checkout")
  expect(window.location.search).toContain(
    `path=${machine.analysis.paths[0]?.id}`,
  )
  expect(
    screen.getByRole("tab", { name: /Paths/ }).getAttribute("aria-selected"),
  ).toBe("true")
})

it("expands a selected path, switches from disruption entries, and copies an uncovered scenario stub", async () => {
  const writeText = vi
    .fn<(text: string) => Promise<void>>()
    .mockResolvedValue(undefined)

  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  })
  const runtime = mount()

  await runtime.settle()
  await click(runtime, machineButton(/checkout/))
  const path = machine.analysis.paths[0]

  expect(path).toBeDefined()
  const trigger = screen.getByRole("button", {
    name: new RegExp(path!.name),
  })

  fireEvent.click(trigger)
  expect(trigger.getAttribute("aria-expanded")).toBe("true")
  const disruption = machine.analysis.disruptions[0]!
  const disrupted = machine.analysis.paths.find(
    (item) => item.id === disruption.pathId,
  )!

  expect(disruption.event).toBe("CANCEL")
  fireEvent.click(screen.getByRole("tab", { name: /Disruptions/ }))
  fireEvent.click(screen.getByRole("button", { name: /CANCEL/ }))
  expect(
    screen.getByRole("tab", { name: /Paths/ }).getAttribute("aria-selected"),
  ).toBe("true")
  expect(
    screen
      .getByRole("button", { name: new RegExp(disrupted.name) })
      .getAttribute("aria-expanded"),
  ).toBe("true")

  const copy = screen.getByRole("button", { name: "Copy scenario stub" })

  await act(async () => {
    fireEvent.click(copy)
    await Promise.all(writeText.mock.results.map((result) => result.value))
  })
  expect(writeText).toHaveBeenCalledWith(
    expect.stringContaining("defineScenario"),
  )
  expect(screen.getByRole("status").textContent).toContain(
    "Scenario stub copied",
  )
  expect(screen.getByLabelText("Scenario playback")).toBeTruthy()
})

it("renders no-final-state and source capability controls only when available", async () => {
  const noFinal = createMachine({
    id: "unfinished",
    initial: "working",
    states: { working: {} },
  })
  const noFinalMachine = buildExplorerMachine(
    {
      ...entry,
      key: "unfinished",
      name: "unfinished",
      file: "src/unfinished.machine.ts",
      dir: "",
    },
    noFinal.getGraph(),
    [],
  )
  const noFinalCatalog = { ...catalog, machines: [noFinalMachine.entry] }

  const runtime = mount(
    {
      liveSessionHref: "/live",
      openFile: vi.fn<NonNullable<ExplorerSource["openFile"]>>(),
    },
    noFinalMachine,
    noFinalCatalog,
  )

  await runtime.settle()
  await click(runtime, machineButton(/unfinished/))
  expect(screen.getByText(/No route reaches an ending/).textContent).toContain(
    "no final states",
  )
  expect(
    screen.getByRole("link", { name: "Live session" }).getAttribute("href"),
  ).toBe("/live")
  expect(
    screen.getByRole("button", { name: /unfinished.machine.ts/ }),
  ).toBeTruthy()
})

it("plays a recorded scenario on one clock, steps between arrivals and keeps the token style", async () => {
  const recording = await recordScenario(model, {
    name: "complete checkout",
    steps: [
      { type: "event", event: { type: "SUBMIT" } },
      { type: "event", event: { type: "PAID" } },
    ],
  })
  const recordedMachine = buildExplorerMachine(entry, model.getGraph(), [
    { file: "src/shop/checkout.scenarios.ts", recording },
  ])
  const recordedCatalog = { ...catalog, machines: [recordedMachine.entry] }

  const runtime = mount({}, recordedMachine, recordedCatalog)

  await runtime.settle()
  await click(runtime, machineButton(/checkout/))
  screen.getByRole("button", { name: "cart, atomic" })
  const bar = screen.getByLabelText("Scenario playback")

  fireEvent.click(
    screen.getByRole("button", { name: "Play complete checkout" }),
  )
  expect(screen.getByRole("button", { name: "Pause scenario" })).toBeTruthy()
  await runtime.play()
  expect(screen.getByRole("button", { name: "Play scenario" })).toBeTruthy()
  expect(bar.textContent).toContain("Final state reached")
  expect(
    screen.getByRole("button", { name: "Step 2: PAID" }).classList,
  ).toContain("is-visited")
  expect(screen.getByText("checkout.complete")).toBeTruthy()

  fireEvent.click(screen.getByRole("button", { name: "Step 1: SUBMIT" }))
  const clockAtMarker = screen.getByLabelText("Playback time").textContent

  fireEvent.keyDown(screen.getByRole("button", { name: "Restart" }), {
    key: "ArrowRight",
  })
  expect(bar.textContent).toContain("SUBMIT")
  expect(bar.textContent).toContain("cart → paying")
  expect(screen.getByLabelText("Playback time").textContent).not.toBe(
    clockAtMarker,
  )
  await runtime.play()
  expect(bar.textContent).toContain("cart → paying")

  await click(runtime, screen.getByRole("button", { name: "Event chip" }))
  expect(window.location.search).toContain("token=chip")
  expect(
    JSON.parse(
      window.localStorage.getItem("relayweave.explorer.motion") ?? "{}",
    ),
  ).toEqual({ token: "chip", trail: true })
})

it("restores the full view from the URL when machine analysis arrives after the catalogue", async () => {
  const recording = await recordScenario(model, {
    name: "complete checkout",
    steps: [
      { type: "event", event: { type: "SUBMIT" } },
      { type: "event", event: { type: "PAID" } },
    ],
  })
  const recordedMachine = buildExplorerMachine(entry, model.getGraph(), [
    { file: "src/shop/checkout.scenarios.ts", recording },
  ])
  const covered = recordedMachine.analysis.paths.find(
    (path) => path.scenarios.length > 0,
  )!
  const scenario = covered.scenarios[0]!
  const paying = model.getGraph().nodes.find((node) => node.key === "paying")!
  const view = `?machine=checkout&path=${covered.id}&state=${paying.id}&tab=detours&layers=guards,detour,parallel&focus=1&scenario=${scenario.id}&step=1&token=dot&trail=0`

  window.history.replaceState(null, "", `/${view}`)
  const analysis = deferred<ExplorerMachine>()
  const runtime = mount({ loadMachine: () => analysis.promise }, machine, {
    ...catalog,
    machines: [recordedMachine.entry],
  })

  await runtime.settle()
  analysis.resolve(recordedMachine)
  await act(async () => {
    await analysis.promise
  })
  await runtime.settle()
  expect(
    screen.getByRole("tab", { name: /Detours/ }).getAttribute("aria-selected"),
  ).toBe("true")
  expect(
    screen
      .getByRole("button", { name: "Focus path" })
      .getAttribute("aria-pressed"),
  ).toBe("true")
  const bar = screen.getByLabelText("Scenario playback")

  expect(bar.textContent).toContain("cart → paying")
  expect(
    screen.getByRole("button", { name: "Dot" }).getAttribute("aria-pressed"),
  ).toBe("true")
  expect(
    screen
      .getByRole("button", { name: "Keep trail" })
      .getAttribute("aria-pressed"),
  ).toBe("false")
  expect(window.location.search).toBe(view)
})

it("explores every path, then restores the view it left", async () => {
  const runtime = mount()

  await runtime.settle()
  await click(runtime, machineButton(/checkout/))
  screen.getByRole("button", { name: "cart, atomic" })
  fireEvent.click(screen.getByRole("tab", { name: /Disruptions/ }))
  const before = window.location.search

  fireEvent.click(screen.getByRole("button", { name: "Explore" }))
  const panel = screen.getByLabelText("Flows")

  expect(panel.textContent).toContain("Exploring")
  await runtime.play()
  expect(screen.getByLabelText("Scenario playback").textContent).toContain(
    "Done · 2 endings, 3/3 transitions",
  )
  expect(panel.textContent).toContain("Endings reached2 / 2")
  fireEvent.click(screen.getByRole("button", { name: "One at a time" }))
  expect(panel.textContent).toContain("Paths · one at a time")
  await click(runtime, screen.getByRole("button", { name: "Exit explore" }))
  expect(
    screen
      .getByRole("tab", { name: /Disruptions/ })
      .getAttribute("aria-selected"),
  ).toBe("true")
  expect(window.location.search).toBe(before)
})

const toggle = createMachine({
  id: "toggle",
  initial: "off",
  states: {
    off: { on: { SWITCH: "on", RESET: "off" } },
    on: { on: { SWITCH: "off" } },
  },
})
const toggleEntry = {
  ...entry,
  key: "toggle",
  name: "toggle",
  file: "src/toggle.machine.ts",
  dir: "",
  stateCount: 2,
}

it("plays a recorded scenario of a machine with no ending and shows which transitions scenarios cover", async () => {
  const recording = await recordScenario(toggle, {
    name: "flip on and off",
    steps: [
      { type: "event", event: { type: "SWITCH" } },
      { type: "event", event: { type: "SWITCH" } },
    ],
  })
  const toggleMachine = buildExplorerMachine(toggleEntry, toggle.getGraph(), [
    { file: "src/toggle.scenarios.ts", recording },
  ])
  const coverage = transitionCoverage(toggleMachine)
  const runtime = mount({}, toggleMachine, {
    ...catalog,
    machines: [toggleMachine.entry],
  })

  await runtime.settle()
  await click(runtime, machineButton(/toggle/))
  expect(toggleMachine.analysis.paths).toEqual([])
  expect(
    screen
      .getByRole("tab", { name: /Scenarios/ })
      .getAttribute("aria-selected"),
  ).toBe("true")
  expect(screen.getByLabelText("Transition coverage").textContent).toContain(
    `${coverage.covered.length} / ${coverage.total} transitions covered`,
  )
  expect(coverage.uncovered).toHaveLength(1)
  const uncovered = screen.getByLabelText("Uncovered transitions")

  expect(within(uncovered).getByText("RESET")).toBeTruthy()
  expect(screen.getByRole("button", { name: "Explore" })).toHaveProperty(
    "disabled",
    true,
  )

  fireEvent.click(screen.getByRole("button", { name: "Play flip on and off" }))
  await runtime.play()
  const bar = screen.getByLabelText("Scenario playback")

  expect(bar.textContent).toContain("Scenario finished")
  expect(
    screen.getByRole("button", { name: "Step 2: SWITCH" }).classList,
  ).toContain("is-visited")
  fireEvent.click(screen.getByRole("tab", { name: /Paths/ }))
  expect(screen.getByText(/No route reaches an ending/)).toBeTruthy()
})

it("labels paths as representative routes", async () => {
  const runtime = mount()

  await runtime.settle()
  await click(runtime, machineButton(/checkout/))
  expect(
    screen.getByText(/Representative routes: one shortest route/),
  ).toBeTruthy()
})

const checkoutSource = `export const checkout = createMachine({
  id: "checkout",
  initial: "cart",
  states: {
    cart: { on: { SUBMIT: "paying" } },
    paying: {
      on: {
        PAID: "complete",
        CANCEL: "cancelled",
      },
    },
    complete: { type: "final" },
    cancelled: { type: "final" },
  },
})
`

it("shows the machine source and marks the selected state or transition", async () => {
  const loadSource = vi
    .fn<NonNullable<ExplorerSource["loadSource"]>>()
    .mockResolvedValue({
      file: "src/shop/checkout.machine.ts",
      text: checkoutSource,
      line: 1,
    })
  const runtime = mount({ loadSource })

  await runtime.settle()
  await click(runtime, machineButton(/checkout/))
  expect(screen.queryByLabelText("Source code")).toBeNull()
  await click(runtime, screen.getByRole("button", { name: "Code" }))
  await act(async () => {})
  expect(loadSource).toHaveBeenCalledWith("checkout", expect.any(AbortSignal))
  const panel = screen.getByLabelText("Source code")

  expect(panel.textContent).toContain("src/shop/checkout.machine.ts")
  expect(panel.textContent).toContain("Machine starts at line 1")
  expect(panel.querySelectorAll(".is-marked")).toHaveLength(0)
  expect(window.location.search).toContain("code=1")

  fireEvent.click(screen.getByRole("button", { name: "paying, atomic" }))
  const marked = () =>
    [...panel.querySelectorAll(".is-marked")].map((row) =>
      row.getAttribute("data-line"),
    )

  expect(marked()).toEqual(["6", "7", "8", "9", "10", "11"])
  fireEvent.click(screen.getByRole("button", { name: "Show CANCEL in source" }))
  expect(marked()).toEqual(["9"])
  expect(panel.textContent).toContain("CANCEL in paying")
  fireEvent.click(screen.getByRole("button", { name: "Close code" }))
  expect(screen.queryByLabelText("Source code")).toBeNull()
})

it("reloads the open code view when a rescan changes the same machine's source", async () => {
  let notify:
    | Parameters<NonNullable<ExplorerSource["subscribe"]>>[0]
    | undefined
  const first = {
    file: "src/shop/checkout.machine.ts",
    text: checkoutSource,
    line: 1,
  }
  const reload = deferred<typeof first>()
  const loadSource = vi
    .fn<NonNullable<ExplorerSource["loadSource"]>>()
    .mockResolvedValueOnce(first)
    .mockReturnValueOnce(reload.promise)
  const runtime = mount({
    loadSource,
    subscribe: (listener) => {
      notify = listener

      return () => {}
    },
  })

  await runtime.settle()
  await click(runtime, machineButton(/checkout/))
  await click(runtime, screen.getByRole("button", { name: "Code" }))
  await act(async () => {})
  expect(screen.getByLabelText("Source code").textContent).not.toContain(
    "REFUNDED",
  )
  await act(async () => {
    notify?.({ files: [entry.file] })
  })
  await runtime.settle()
  expect(loadSource).toHaveBeenCalledTimes(2)
  // The previous text stays until the new source resolves.
  expect(screen.getByLabelText("Source code").textContent).toContain("complete")
  expect(screen.getByLabelText("Source code").textContent).not.toContain(
    "REFUNDED",
  )
  await act(async () => {
    reload.resolve({
      ...first,
      text: checkoutSource.replace("complete: {", "REFUNDED: {"),
    })
  })
  expect(screen.getByLabelText("Source code").textContent).toContain("REFUNDED")
})

it("offers the code view only when the source can load it", async () => {
  const runtime = mount()

  await runtime.settle()
  await click(runtime, machineButton(/checkout/))
  expect(screen.queryByRole("button", { name: "Code" })).toBeNull()
})

it("keeps the open machine and shows the error when a refresh fails", async () => {
  let notify:
    | Parameters<NonNullable<ExplorerSource["subscribe"]>>[0]
    | undefined
  let failing = false
  const runtime = mount({
    loadCatalog: () =>
      failing
        ? Promise.reject(new Error("statecharts.config.json: bad include"))
        : Promise.resolve(catalog),
    subscribe: (listener) => {
      notify = listener

      return () => {}
    },
  })

  await runtime.settle()
  await click(runtime, machineButton(/checkout/))
  failing = true
  await act(async () => {
    notify?.({ files: [] })
  })
  await act(async () => {})
  expect(screen.getByRole("alert").textContent).toContain("bad include")
  expect(screen.getByRole("button", { name: "cart, atomic" })).toBeTruthy()
})

it("requests a machine's source by catalogue key and rejects a malformed answer", async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ file: "src/a.machine.ts", text: "x", line: 3 }),
    )
    .mockResolvedValueOnce(Response.json({ file: "src/a.machine.ts" }))

  vi.stubGlobal("fetch", fetchMock)
  const http = createHttpExplorerSource("http://explorer.test")
  const signal = new AbortController().signal

  await expect(http.loadSource?.("a~2", signal)).resolves.toEqual({
    file: "src/a.machine.ts",
    text: "x",
    line: 3,
  })
  expect(fetchMock.mock.calls[0]?.[0]).toBe(
    "http://explorer.test/api/source?machine=a~2",
  )
  await expect(http.loadSource?.("a", signal)).rejects.toThrow(
    "Invalid explorer source response",
  )
  vi.unstubAllGlobals()
})

it("says the config is invalid without a stale root or a watching indicator, then recovers", async () => {
  const runtime = createTestRuntime()
  let broken = true
  let notify:
    | Parameters<NonNullable<ExplorerSource["subscribe"]>>[0]
    | undefined
  const source = trackedSource(runtime, catalog, machine, {
    loadSession: () =>
      runtime.track(
        Promise.resolve(
          broken
            ? {
                version: "0.1.0",
                watching: true,
                error: {
                  kind: "config" as const,
                  message:
                    "statecharts.config.json.endings.paid: expected success, failure, or neutral",
                },
              }
            : { version: "0.1.0", root: "./src", watching: true },
        ),
      ),
    loadCatalog: () =>
      broken
        ? runtime.track(Promise.reject(new Error("422 Unprocessable Entity")))
        : runtime.track(Promise.resolve(catalog)),
    subscribe: (listener) => {
      notify = listener

      return () => {}
    },
  })

  render(runtime.provide(<Explorer source={source} />))
  await runtime.settle()

  expect(screen.getByText("statecharts.config.json is invalid")).toBeTruthy()
  expect(screen.getByText(/endings\.paid: expected success/)).toBeTruthy()
  expect(screen.queryByText(/Watching/)).toBeNull()
  expect(screen.queryByText("./src")).toBeNull()
  expect(screen.queryByText("Unable to load machine")).toBeNull()

  broken = false
  await act(async () => notify?.({ files: ["statecharts.config.json"] }))
  await runtime.settle()
  expect(screen.queryByText("statecharts.config.json is invalid")).toBeNull()
  expect(screen.getByText(/Watching \.\/src/)).toBeTruthy()
})

it("shows the invalid config after a rescan the server rejects, and clears the stale catalogue", async () => {
  const runtime = createTestRuntime()
  let broken = false
  const rescan = vi.fn<NonNullable<ExplorerSource["rescan"]>>(() => {
    broken = true

    return Promise.reject(new Error("422 Unprocessable Entity"))
  })
  const source = trackedSource(runtime, catalog, machine, {
    rescan,
    loadSession: () =>
      runtime.track(
        Promise.resolve(
          broken
            ? {
                version: "0.1.0",
                watching: false,
                error: {
                  kind: "config" as const,
                  message: "statecharts.config.json.root: expected a string",
                },
              }
            : { version: "0.1.0", root: "./src", watching: false },
        ),
      ),
    loadCatalog: () =>
      broken
        ? runtime.track(Promise.reject(new Error("422 Unprocessable Entity")))
        : runtime.track(Promise.resolve(catalog)),
  })

  render(runtime.provide(<Explorer source={source} />))
  await runtime.settle()
  await click(runtime, machineButton(/checkout/))
  expect(screen.getByRole("button", { name: "cart, atomic" })).toBeTruthy()
  await click(runtime, screen.getByRole("button", { name: "Rescan" }))
  await runtime.settle()
  expect(rescan).toHaveBeenCalledOnce()
  expect(screen.getByText("statecharts.config.json is invalid")).toBeTruthy()
  expect(screen.getByText(/root: expected a string/)).toBeTruthy()
  expect(screen.queryByRole("button", { name: "cart, atomic" })).toBeNull()
})

it("explains an empty catalogue with the real option name and notes a missing root", async () => {
  const empty = { ...catalog, machines: [] }
  const runtime = createTestRuntime()

  render(
    runtime.provide(
      <Explorer
        source={trackedSource(runtime, empty, machine, {
          cliDocsHref: "/docs/reference/cli",
          loadSession: () =>
            runtime.track(
              Promise.resolve({
                version: "0.1.0",
                root: "./srcc",
                rootExists: false,
                watching: true,
              }),
            ),
        })}
      />,
    ),
  )
  await runtime.settle()

  expect(screen.getByText("The scan root ./srcc does not exist")).toBeTruthy()
  expect(screen.getByText("statecharts.config.json")).toBeTruthy()
  expect(
    screen
      .getByRole("link", { name: "How to configure the scan root" })
      .getAttribute("href"),
  ).toBe("/docs/reference/cli")
  expect(screen.queryByText(/include paths/)).toBeNull()
})

it("shows why a file could not be opened instead of dropping the rejection", async () => {
  const runtime = mount({
    openFile: () =>
      Promise.reject(new Error('Could not run the editor command "ed"')),
  })

  await runtime.settle()
  await click(runtime, machineButton(/checkout/))
  await click(
    runtime,
    screen.getByRole("button", { name: /checkout\.machine\.ts/ }),
  )

  expect(screen.getByRole("alert").textContent).toContain(
    'Could not run the editor command "ed"',
  )
})

it("warns about an event the scenario sent that no transition handled, on the list and the bar", async () => {
  const recording = await recordScenario(model, {
    name: "typo",
    steps: [
      { type: "event", event: { type: "PAID" } },
      { type: "event", event: { type: "SUBMIT" } },
    ],
  })
  const recordedMachine = buildExplorerMachine(entry, model.getGraph(), [
    { file: "src/shop/checkout.scenarios.ts", recording },
  ])
  const runtime = mount({}, recordedMachine, {
    ...catalog,
    machines: [recordedMachine.entry],
  })

  await runtime.settle()
  await click(runtime, machineButton(/checkout/))
  await click(runtime, screen.getByRole("tab", { name: /Scenarios/ }))

  expect(screen.getByText(/Ignored: PAID \(step 1\)/)).toBeTruthy()
  await click(runtime, screen.getByRole("button", { name: "Play typo" }))
  expect(
    screen.getByRole("button", {
      name: "Step 1: PAID (ignored: no transition)",
    }),
  ).toBeTruthy()
  expect(
    screen
      .getByRole("button", { name: "Step 2: SUBMIT" })
      .classList.contains("is-ignored"),
  ).toBe(false)
})

it("claims Ctrl+K so a host page's own search shortcut does not also open", async () => {
  const hostShortcut = vi.fn<(event: KeyboardEvent) => string>(
    (event) => event.key,
  )

  window.addEventListener("keydown", hostShortcut)
  const runtime = mount()

  try {
    await runtime.settle()
    const pressed = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })

    await act(async () => {
      document.body.dispatchEvent(pressed)
    })

    expect(pressed.defaultPrevented).toBe(true)
    expect(hostShortcut).not.toHaveBeenCalled()
    expect(
      screen.getByRole("dialog", { hidden: true }).hasAttribute("open"),
    ).toBe(true)
  } finally {
    window.removeEventListener("keydown", hostShortcut)
  }
})
