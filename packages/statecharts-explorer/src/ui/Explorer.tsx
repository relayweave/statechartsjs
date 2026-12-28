import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import type { ReactElement } from "react"
import {
  ChevronDown,
  ChevronRight,
  Code,
  ExternalLink,
  GitBranch,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  TriangleAlert,
  Undo2,
  X,
  Zap,
} from "lucide-react"
import type { GraphModel } from "@relayweave/statecharts"
import {
  formatViewState,
  guardLabel,
  locateState,
  locateTransition,
  parseExplorerCatalog,
  parseExplorerMachine,
  parseViewState,
  scenarioStub,
  transitionCoverage,
} from "../index.js"
import type {
  CatalogEntry,
  ExplorerCatalog,
  ExplorerMachine,
  ExplorerScenario,
  ExplorerViewState,
  FlowsTab,
  LayerState,
  LineRange,
  MachineSource,
  PathFlow,
  TokenStyle,
} from "../index.js"
import { TimelineClock } from "../motion/clock.js"
import { captionAt, exploreProgress } from "../motion/frame.js"
import { exploreTreeOps, pathOps, scenarioOps } from "../motion/ops.js"
import { createMotionScene } from "../motion/scene.js"
import {
  arrivalStops,
  buildSequentialTimeline,
  buildTimeline,
  type Timeline,
} from "../motion/timeline.js"
import { ExplorerCanvas, type CanvasMotion } from "./canvas/ExplorerCanvas.js"
import { CodePanel, type CodeState } from "./CodePanel.js"
import { ExplorePanel, realEdges, type ExploreMode } from "./ExplorePanel.js"
import type { GraphLayout } from "./graph-layout.js"
import { useExplorerRuntime } from "./runtime.js"
import { useClockState, useReducedMotion } from "./motion-hooks.js"
import { ScenarioBar, type BarCaption, type BarMarker } from "./ScenarioBar.js"

/** Why the latest scan produced no catalog. */
export interface ExplorerSessionError {
  /** `config` when `statecharts.config.json` is invalid; `scan` for any other failure. */
  readonly kind: "config" | "scan"
  readonly message: string
}
export interface ExplorerSession {
  readonly version: string
  readonly command?: string
  /** The directory being scanned; absent while the scan has failed. */
  readonly root?: string
  /** False when `root` does not exist. Defaults to true. */
  readonly rootExists?: boolean
  readonly watching: boolean
  /** Present while the latest scan failed; the catalog is unavailable. */
  readonly error?: ExplorerSessionError
}
export interface ExplorerSource {
  readonly mode: "cli" | "embedded"
  loadSession(signal: AbortSignal): Promise<ExplorerSession>
  loadCatalog(signal: AbortSignal): Promise<ExplorerCatalog>
  loadMachine(key: string, signal: AbortSignal): Promise<ExplorerMachine>
  subscribe?(
    listener: (change: { readonly files: readonly string[] }) => void,
  ): () => void
  rescan?(): Promise<void>
  openFile?(entry: CatalogEntry): Promise<void>
  /** The machine's source file; the Code view is offered only when this exists. */
  loadSource?(key: string, signal: AbortSignal): Promise<MachineSource>
  readonly liveSessionHref?: string
  /** Links to the host's own pages, shown under the brand. They replace the page, so an embedding frame can leave its parent. */
  readonly links?: readonly { readonly label: string; readonly href: string }[]
  /** Where the empty state links for configuring the scan root; defaults to the CLI's documentation on GitHub. */
  readonly cliDocsHref?: string
}

const defaultCliDocsHref =
  "https://github.com/relayweave/statechartsjs/tree/main/packages/statecharts-cli#statechart-explorer"

function isSessionError(value: unknown): value is ExplorerSessionError {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    (value.kind === "config" || value.kind === "scan") &&
    "message" in value &&
    typeof value.message === "string"
  )
}

export function createHttpExplorerSource(base = ""): ExplorerSource {
  async function request(
    path: string,
    signal?: AbortSignal,
    init?: RequestInit,
  ): Promise<unknown> {
    const response = await fetch(`${base}${path}`, { ...init, signal })

    if (!response.ok) {
      let message = `${response.status} ${response.statusText}`

      try {
        const body: unknown = await response.json()

        if (
          typeof body === "object" &&
          body !== null &&
          "error" in body &&
          typeof body.error === "string"
        )
          message = body.error
      } catch {
        /* Keep the status when the error body is not JSON. */
      }

      throw new Error(message)
    }

    return response.status === 204 ? undefined : response.json()
  }

  return {
    mode: "cli",
    async loadSession(signal) {
      const value = await request("/api/session", signal)

      if (
        typeof value !== "object" ||
        value === null ||
        !("version" in value) ||
        typeof value.version !== "string" ||
        !("watching" in value) ||
        typeof value.watching !== "boolean"
      )
        throw new TypeError("Invalid explorer session response")
      const { command, root, rootExists, error } = value as Record<
        string,
        unknown
      >

      if (
        (command !== undefined && typeof command !== "string") ||
        (root !== undefined && typeof root !== "string") ||
        (rootExists !== undefined && typeof rootExists !== "boolean") ||
        (error !== undefined && !isSessionError(error)) ||
        (root === undefined) === (error === undefined)
      )
        throw new TypeError("Invalid explorer session response")

      return {
        version: value.version,
        watching: value.watching,
        ...(typeof command === "string" ? { command } : {}),
        ...(typeof root === "string" ? { root } : {}),
        ...(typeof rootExists === "boolean" ? { rootExists } : {}),
        ...(isSessionError(error) ? { error } : {}),
      }
    },
    async loadCatalog(signal) {
      return parseExplorerCatalog(await request("/api/catalog", signal))
    },
    async loadMachine(key, signal) {
      return parseExplorerMachine(
        await request(`/api/machines/${encodeURIComponent(key)}`, signal),
      )
    },
    async loadSource(key, signal) {
      const value = await request(
        `/api/source?machine=${encodeURIComponent(key)}`,
        signal,
      )

      if (
        typeof value !== "object" ||
        value === null ||
        !("file" in value) ||
        typeof value.file !== "string" ||
        !("text" in value) ||
        typeof value.text !== "string" ||
        !("line" in value) ||
        typeof value.line !== "number" ||
        !Number.isSafeInteger(value.line)
      )
        throw new TypeError("Invalid explorer source response")

      return { file: value.file, text: value.text, line: value.line }
    },
    subscribe(listener) {
      const events = new EventSource(`${base}/api/events`)

      events.addEventListener("change", (event) => {
        const value: unknown = JSON.parse((event as MessageEvent<string>).data)

        if (
          typeof value === "object" &&
          value !== null &&
          "files" in value &&
          Array.isArray(value.files) &&
          value.files.every((file) => typeof file === "string")
        )
          listener({ files: value.files })
      })

      return () => events.close()
    },
    async rescan() {
      await request("/api/rescan", undefined, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      })
    },
    async openFile(entry) {
      const result = await request("/api/open", undefined, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: entry.key }),
      })

      if (
        typeof result === "object" &&
        result !== null &&
        "href" in result &&
        typeof result.href === "string"
      )
        // Editor protocol links hand off to the OS without replacing this page.
        window.location.assign(result.href)
    },
  }
}

const tabOptions: readonly { id: FlowsTab; label: string }[] = [
  { id: "paths", label: "Paths" },
  { id: "scenarios", label: "Scenarios" },
  { id: "disruptions", label: "Disruptions" },
  { id: "detours", label: "Detours" },
]
const rootName = (root: string) => (root.startsWith("./") ? root : `./${root}`)
const basename = (file: string) => file.split("/").at(-1) ?? file
const timeLabel = (ms: number) =>
  ms >= 1000 ? `${(ms / 1000).toFixed(1)}s virtual` : `${ms}ms virtual`
const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`
const motionStorageKey = "relayweave.explorer.motion"

/** Token style and trail choice saved from an earlier visit. */
function storedMotion(): { token?: TokenStyle; trail?: boolean } {
  try {
    const value: unknown = JSON.parse(
      window.localStorage.getItem(motionStorageKey) ?? "{}",
    )

    if (typeof value !== "object" || value === null) return {}
    const { token, trail } = value as Record<string, unknown>

    return {
      ...(token === "dot" || token === "comet" || token === "chip"
        ? { token }
        : {}),
      ...(typeof trail === "boolean" ? { trail } : {}),
    }
  } catch {
    return {}
  }
}

/** Where the clock goes once the next timeline loads. */
type PendingPlayback =
  | "play"
  | { readonly step: number }
  | { readonly timeMs: number }
  | null

interface Exploring {
  readonly mode: ExploreMode
  /** The Explorer view to restore on exit. */
  readonly restore: {
    readonly pathId: string | null
    readonly stateId: string | null
    readonly scenarioId: string | null
    readonly tab: FlowsTab
    readonly layers: LayerState
    readonly focus: boolean
    readonly timeMs: number
  }
}

const travelOptions = {
  speed: 0.2,
  minMoveMs: 220,
  maxMoveMs: 1600,
  tailMs: 1200,
}
const exploreOptions = { speed: 0.26, minMoveMs: 220, maxMoveMs: 1200 }

/** Last recorded step whose moves have completed at T. */
function completedStep(timeline: Timeline, timeMs: number): number {
  let step = 0

  for (const group of timeline.groups)
    if (group.t1 <= timeMs) step = Math.max(step, group.id)

  return step
}

export function Explorer({
  source,
}: {
  readonly source: ExplorerSource
}): ReactElement {
  const [session, setSession] = useState<ExplorerSession | null>(null)
  const [catalog, setCatalog] = useState<ExplorerCatalog | null>(null)
  const [machine, setMachine] = useState<ExplorerMachine | null>(null)
  // Bumped whenever a machine is (re)loaded, so views of its source file follow a rescan.
  const [machineLoads, setMachineLoads] = useState(0)
  const [failedEntry, setFailedEntry] = useState<CatalogEntry | null>(null)
  const [loadError, setLoadError] = useState("")
  const [actionError, setActionError] = useState("")
  const [busy, setBusy] = useState(false)
  const [search, setSearch] = useState("")
  const [commandOpen, setCommandOpen] = useState(false)
  const [initialView] = useState(() => parseViewState(window.location.search))
  const [tab, setTab] = useState<FlowsTab>(initialView.tab)
  const [layers, setLayers] = useState<LayerState>(initialView.layers)
  const [focus, setFocus] = useState(initialView.focus)
  const [pathId, setPathId] = useState<string | null>(null)
  const [stateId, setStateId] = useState<string | null>(null)
  const [scenarioId, setScenarioId] = useState<string | null>(null)
  const [tokenStyle, setTokenStyle] = useState<TokenStyle>(
    () => initialView.token ?? storedMotion().token ?? "comet",
  )
  const [keepTrail, setKeepTrail] = useState(
    () => initialView.trail ?? storedMotion().trail ?? true,
  )
  const [edgeId, setEdgeId] = useState<string | null>(null)
  const [codeOpen, setCodeOpen] = useState(initialView.code ?? false)
  const [codeState, setCodeState] = useState<CodeState>({ status: "loading" })
  const shownCodeKey = useRef<string | undefined>(undefined)
  const [exploring, setExploring] = useState<Exploring | null>(null)
  const [laidOut, setLaidOut] = useState<{
    readonly graph: GraphModel
    readonly layout: GraphLayout
  } | null>(null)
  const runtime = useExplorerRuntime()
  const [clock] = useState(() => new TimelineClock(runtime.frames))
  const pendingRef = useRef<PendingPlayback>(null)
  const reduced = useReducedMotion()
  const [toast, setToast] = useState("")
  const [leftOpen, setLeftOpen] = useState(false)
  const [rightOpen, setRightOpen] = useState(false)
  const [closedFolders, setClosedFolders] = useState<Set<string>>(new Set())
  const [rescanBusy, setRescanBusy] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const catalogRef = useRef(catalog)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const machineRef = useRef(machine)
  const pathRef = useRef(pathId)
  const sourceRef = useRef(source)

  machineRef.current = machine
  pathRef.current = pathId
  catalogRef.current = catalog
  sourceRef.current = source
  const root = session?.root === undefined ? null : rootName(session.root)
  const cliDocsHref = source.cliDocsHref ?? defaultCliDocsHref

  const openFile = (entry: CatalogEntry): void => {
    setActionError("")
    void sourceRef.current.openFile?.(entry).catch((error: unknown) => {
      setActionError(error instanceof Error ? error.message : String(error))
    })
  }

  const selectMachine = useCallback(
    async (key: string, path?: string, restore?: ExplorerViewState) => {
      setBusy(true)
      setLoadError("")
      setFailedEntry(null)
      clock.pause()
      setExploring(null)

      try {
        const loaded = await sourceRef.current.loadMachine(
          key,
          new AbortController().signal,
        )

        setMachine(loaded)
        setMachineLoads((count) => count + 1)
        const selected =
          loaded.analysis.paths.find(
            (item) => item.id === (restore?.path ?? path),
          ) ?? loaded.analysis.paths[0]

        setPathId(selected?.id ?? null)
        setStateId(
          restore?.state &&
            loaded.graph.nodes.some((node) => node.id === restore.state)
            ? restore.state
            : null,
        )
        const scenario = loaded.scenarios.find(
          (item) => item.id === restore?.scenario && item.status === "recorded",
        )

        setEdgeId(null)
        setScenarioId(
          scenario?.id ??
            selected?.scenarios[0]?.id ??
            (loaded.analysis.paths.length === 0
              ? (loaded.scenarios.find((item) => item.status === "recorded")
                  ?.id ?? null)
              : null),
        )
        pendingRef.current =
          scenario && restore?.step !== undefined && restore.step > 0
            ? { step: Math.min(restore.step, scenario.steps.length - 1) }
            : null
        setFocus(
          restore?.focus ??
            Boolean(
              selected &&
              (loaded.analysis.paths.length > 25 ||
                loaded.analysis.counts.states > 60),
            ),
        )
        const wanted = restore?.tab ?? "paths"

        // Without routes the Paths tab is empty; open the scenarios instead.
        setTab(
          wanted === "paths" &&
            loaded.analysis.paths.length === 0 &&
            loaded.scenarios.length > 0
            ? "scenarios"
            : wanted,
        )

        if (restore) setLayers(restore.layers)
        setLeftOpen(false)
        setCommandOpen(false)
      } catch (error) {
        setMachine(null)
        setFailedEntry(
          catalogRef.current?.machines.find((entry) => entry.key === key) ??
            null,
        )
        setLoadError(error instanceof Error ? error.message : String(error))
      } finally {
        setBusy(false)
      }
    },
    [clock],
  )

  const refresh = useCallback(
    async (files: readonly string[] = [], reloadMachine = false) => {
      try {
        const signal = new AbortController().signal
        const nextSession = await source.loadSession(signal)

        setSession(nextSession)

        if (nextSession.error) {
          // Nothing from an earlier scan is still true: drop it with the stale root.
          setCatalog(null)
          setMachine(null)
          setPathId(null)
          setLoadError("")

          return
        }

        const nextCatalog = await source.loadCatalog(signal)

        setCatalog(nextCatalog)
        setLoadError("")
        const prior = machineRef.current?.entry.key ?? initialView.machine
        const entry = nextCatalog.machines.find((item) => item.key === prior)

        if (entry && machineRef.current && (files.length > 0 || reloadMachine))
          void selectMachine(
            entry.key,
            pathRef.current ?? undefined,
            parseViewState(window.location.search),
          )
        else if (prior && !entry) {
          setMachine(null)
          setPathId(null)
          const first = nextCatalog.machines[0]

          if (first) void selectMachine(first.key)
        } else if (prior && !machineRef.current)
          void selectMachine(prior, undefined, initialView)
        else if (!prior && !machineRef.current) {
          const first = nextCatalog.machines.find((item) => !item.error)

          if (first) void selectMachine(first.key)
        }

        if (files.length)
          setToast(
            `${basename(files.find((file) => nextCatalog.machines.some((item) => item.file === file)) ?? files[0]!)} updated`,
          )
      } catch (error) {
        setLoadError(error instanceof Error ? error.message : String(error))
      }
    },
    [initialView, selectMachine, source],
  )

  useEffect(() => {
    void refresh()
  }, [refresh])
  useEffect(
    () =>
      source.subscribe?.(({ files }) => {
        void refresh(files)
      }),
    [refresh, source],
  )
  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(""), 2600)

    return () => window.clearTimeout(timer)
  }, [toast])
  useEffect(() => {
    const dialog = dialogRef.current

    if (!dialog) return

    if (commandOpen) {
      if (typeof dialog.showModal === "function") dialog.showModal()
      else dialog.setAttribute("open", "")
    } else {
      if (typeof dialog.close === "function") dialog.close()
      else dialog.removeAttribute("open")
    }
  }, [commandOpen])

  const paths = machine?.analysis.paths ?? []
  const selectedPath = paths.find((item) => item.id === pathId) ?? null
  const activeScenario: ExplorerScenario | null =
    machine?.scenarios.find(
      (item) => item.id === scenarioId && item.status === "recorded",
    ) ?? null
  const layout =
    machine && laidOut?.graph === machine.graph ? laidOut.layout : null
  const scene = useMemo(
    () =>
      machine && layout
        ? createMotionScene(machine.graph, machine.analysis, layout)
        : null,
    [machine, layout],
  )
  const travelTimeline = useMemo(
    () =>
      activeScenario && scene
        ? buildTimeline(scenarioOps(activeScenario, scene), {
            ...travelOptions,
            finals: scene.finals,
            resting: scene.resting,
          })
        : null,
    [activeScenario, scene],
  )
  const exploreMode = exploring?.mode ?? null
  const exploreTimeline = useMemo(() => {
    if (!exploreMode || !scene || !machine) return null
    const options = {
      ...exploreOptions,
      finals: scene.finals,
      resting: scene.resting,
    }

    return exploreMode === "flood"
      ? buildTimeline(exploreTreeOps(machine.analysis.paths, scene), {
          ...options,
          tailMs: 1800,
        })
      : buildSequentialTimeline(
          machine.analysis.paths.map((path) => pathOps(path, scene)),
          { ...options, tailMs: 1000, gapMs: 1000 },
        )
  }, [exploreMode, scene, machine])
  const timeline = exploreMode ? exploreTimeline : travelTimeline
  const step = useClockState(clock, (state) =>
    travelTimeline && !exploreMode
      ? completedStep(travelTimeline, state.timeMs)
      : 0,
  )
  const motion = useMemo<CanvasMotion | null>(
    () =>
      timeline
        ? {
            clock,
            timeline,
            kind: exploreMode ? "explore" : "travel",
            tokenStyle,
            keepTrail,
            reduced,
          }
        : null,
    [clock, timeline, exploreMode, tokenStyle, keepTrail, reduced],
  )

  useEffect(() => {
    if (!machine) return
    let alive = true
    const graph = machine.graph

    void runtime.layout(graph, { nodeSizing: "explorer" }).then((result) => {
      if (alive) setLaidOut({ graph, layout: result })
    })

    return () => {
      alive = false
    }
  }, [machine, runtime])
  useEffect(() => clock.setReduced(reduced), [clock, reduced])
  useEffect(() => () => clock.pause(), [clock])
  useEffect(() => {
    if (!timeline) {
      clock.load(0, [])

      return
    }

    clock.load(
      timeline.totalMs,
      scene ? arrivalStops(timeline, scene.resting) : [],
    )
    const pending = pendingRef.current

    pendingRef.current = null

    if (pending === "play") clock.play()
    else if (pending && "step" in pending)
      clock.seek(timeline.groups[pending.step]?.t1 ?? 0)
    else if (pending) clock.seek(pending.timeMs)
  }, [clock, timeline, scene])
  useEffect(() => {
    try {
      window.localStorage.setItem(
        motionStorageKey,
        JSON.stringify({ token: tokenStyle, trail: keepTrail }),
      )
    } catch {
      // Storage may be unavailable (private mode); the URL still carries the choice.
    }
  }, [tokenStyle, keepTrail])
  useEffect(() => {
    if (!machine) return
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${formatViewState({
        tab,
        layers,
        focus,
        machine: machine.entry.key,
        ...(pathId ? { path: pathId } : {}),
        ...(stateId ? { state: stateId } : {}),
        ...(scenarioId ? { scenario: scenarioId, step } : {}),
        token: tokenStyle,
        trail: keepTrail,
        ...(codeOpen && source.loadSource ? { code: true } : {}),
      })}`,
    )
  }, [
    tab,
    layers,
    focus,
    machine,
    pathId,
    stateId,
    scenarioId,
    step,
    tokenStyle,
    keepTrail,
    codeOpen,
    source.loadSource,
  ])
  const machineKey = machine?.entry.key

  useEffect(() => {
    if (!codeOpen || !source.loadSource || !machineKey) {
      shownCodeKey.current = undefined

      return
    }

    const controller = new AbortController()

    // A reload of the machine already on screen keeps its text until the new source arrives.
    if (shownCodeKey.current !== machineKey) setCodeState({ status: "loading" })
    source.loadSource(machineKey, controller.signal).then(
      (loaded) => {
        if (!controller.signal.aborted) {
          shownCodeKey.current = machineKey
          setCodeState({ status: "ready", source: loaded })
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          shownCodeKey.current = undefined
          setCodeState({
            status: "error",
            message: error instanceof Error ? error.message : String(error),
          })
        }
      },
    )

    return () => controller.abort()
  }, [codeOpen, source, machineKey, machineLoads])

  useEffect(() => {
    // Claimed in the capture phase so a host page's own Ctrl+K search, which listens
    // on the window as well, does not open on top of the machine palette.
    const claimSearch = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k")
        return
      event.preventDefault()
      event.stopPropagation()
      setCommandOpen(true)
      window.setTimeout(() => searchRef.current?.focus(), 0)
    }

    window.addEventListener("keydown", claimSearch, true)

    return () => window.removeEventListener("keydown", claimSearch, true)
  }, [])
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (commandOpen || leftOpen || rightOpen) {
          setCommandOpen(false)
          setLeftOpen(false)
          setRightOpen(false)
        } else if (stateId) setStateId(null)
        else if (focus) setFocus(false)
      }

      const target = event.target
      const inBar =
        target instanceof Element &&
        target.closest('[aria-label="Scenario playback"]') !== null
      const inCanvas =
        target instanceof Element && target.closest(".react-flow") !== null
      const inScrubber =
        target instanceof HTMLInputElement && target.type === "range"

      if (
        (inBar || inCanvas) &&
        !inScrubber &&
        (event.key === "ArrowLeft" || event.key === "ArrowRight")
      ) {
        event.preventDefault()
        clock.step(event.key === "ArrowRight" ? 1 : -1)
      }

      if (inBar && event.key === " ") {
        event.preventDefault()
        clock.toggle()
      }
    }

    window.addEventListener("keydown", keydown)

    return () => window.removeEventListener("keydown", keydown)
  }, [clock, commandOpen, focus, leftOpen, rightOpen, stateId])

  const entries = (catalog?.machines ?? []).filter((entry) =>
    `${entry.name} ${entry.file}`.toLowerCase().includes(search.toLowerCase()),
  )
  const groups = new Map<string, CatalogEntry[]>()

  for (const entry of entries)
    groups.set(entry.dir, [...(groups.get(entry.dir) ?? []), entry])
  const flowTabs = tabOptions.map(({ id, label }) => ({
    id,
    label,
    count:
      id === "paths"
        ? paths.length
        : id === "scenarios"
          ? (machine?.scenarios.length ?? 0)
          : id === "disruptions"
            ? (machine?.analysis.disruptions.length ?? 0)
            : (machine?.analysis.detours.length ?? 0),
  }))
  const coverage = useMemo(
    () => (machine ? transitionCoverage(machine) : null),
    [machine],
  )
  const uncovered = useMemo(
    () =>
      tab === "scenarios" && coverage && coverage.covered.length > 0
        ? new Set(coverage.uncovered)
        : undefined,
    [tab, coverage],
  )
  const recordedScenarios = (machine?.scenarios ?? []).filter(
    (item) => item.status === "recorded",
  )
  const codeRange: { range: LineRange | null; subject: string } | null =
    codeState.status === "ready" && machine
      ? edgeId
        ? {
            range: locateTransition(codeState.source, machine.graph, edgeId),
            subject: (() => {
              const edge = machine.graph.edges.find(
                (item) => item.id === edgeId,
              )

              return edge
                ? `${edge.kind === "event" ? edge.event : edge.kind} in ${machine.graph.nodes.find((node) => node.id === edge.source)?.key ?? edge.source}`
                : "transition"
            })(),
          }
        : stateId
          ? {
              range: locateState(codeState.source, machine.graph, stateId),
              subject:
                machine.graph.nodes.find((node) => node.id === stateId)?.key ??
                stateId,
            }
          : { range: null, subject: "" }
      : null

  function selectState(id: string | null): void {
    setStateId(id)
    setEdgeId(null)
  }

  function playScenario(scenario: ExplorerScenario): void {
    if (scenario.id === scenarioId && travelTimeline && !exploreMode) {
      clock.restart()

      return
    }

    setPathId(scenario.covers[0] ?? null)
    setScenarioId(scenario.id)
    pendingRef.current = "play"
  }

  function choosePath(path: PathFlow, withScenario = true): void {
    setPathId(path.id)
    setScenarioId(withScenario ? (path.scenarios[0]?.id ?? null) : null)
    pendingRef.current = null

    if (machine && (paths.length > 25 || machine.analysis.counts.states > 60))
      setFocus(true)
  }

  function startScenario(path: PathFlow, id: string): void {
    if (id === scenarioId && travelTimeline && !exploreMode) {
      setPathId(path.id)
      clock.restart()

      return
    }

    choosePath(path, false)
    setScenarioId(id)
    pendingRef.current = "play"
  }

  function toggleExplore(): void {
    if (exploring) {
      const { restore } = exploring

      setExploring(null)
      setPathId(restore.pathId)
      setStateId(restore.stateId)
      setScenarioId(restore.scenarioId)
      setTab(restore.tab)
      setLayers(restore.layers)
      setFocus(restore.focus)
      pendingRef.current =
        restore.timeMs > 0 ? { timeMs: restore.timeMs } : null

      return
    }

    setExploring({
      mode: "flood",
      restore: {
        pathId,
        stateId,
        scenarioId,
        tab,
        layers,
        focus,
        timeMs: clock.getState().timeMs,
      },
    })
    setStateId(null)
    setRightOpen(true)
    pendingRef.current = "play"
  }

  function chooseExploreMode(mode: ExploreMode): void {
    if (!exploring || exploring.mode === mode) return
    setExploring({ ...exploring, mode })
    pendingRef.current = "play"
  }

  const describeTravel = (timeMs: number, playing: boolean): BarCaption => {
    const covered = activeScenario
      ? activeScenario.covers
          .map((id) => paths.find((item) => item.id === id)?.name)
          .filter(Boolean)
      : []
    const forScenario = covered.length
      ? `Covers route “${covered[0]}”${covered.length > 1 ? ` and ${covered.length - 1} more` : ""}`
      : `${plural(activeScenario?.steps.length ? activeScenario.steps.length - 1 : 0, "step")} · ${timeLabel(activeScenario?.virtualMs ?? 0)}`

    if (!activeScenario || !travelTimeline)
      return {
        event: "No scenario",
        detail: machine?.scenarios.some((item) => item.status === "recorded")
          ? "Pick a scenario to play"
          : "This machine has no recorded scenarios",
        tone: "muted",
      }

    if (!playing && timeMs === 0)
      return {
        event: activeScenario.name,
        detail: forScenario,
        tone: "default",
      }

    if (timeMs >= travelTimeline.endMs) {
      const finished = activeScenario.steps.at(-1)?.status === "done"

      return {
        event: finished ? "Final state reached" : "Scenario finished",
        detail: `${activeScenario.name} · ${plural(activeScenario.steps.length - 1, "step")}`,
        tone: finished ? "done" : "default",
      }
    }

    const current = travelTimeline.groups.findLast(
      (group) => group.t0 <= timeMs,
    )
    const ignored = current && activeScenario.steps[current.id]?.ignored
    const caption = captionAt(travelTimeline, timeMs)

    if (ignored)
      return {
        event: `${activeScenario.steps[current.id]!.label} ignored`,
        detail: "No transition handled it in the current state",
        tone: "warning",
      }

    return caption
      ? {
          event: caption.event,
          detail: caption.detail,
          tone: caption.disruption ? "disruption" : "default",
        }
      : { event: "start", detail: activeScenario.name, tone: "default" }
  }

  const describeExplore = (timeMs: number, playing: boolean): BarCaption => {
    if (!exploreTimeline || !machine)
      return { event: "Exploring…", detail: "", tone: "muted" }

    if (!playing && timeMs === 0)
      return {
        event: "Press “Explore” to try each representative route",
        detail: "",
        tone: "muted",
      }
    const progress = exploreProgress(exploreTimeline, timeMs)

    if (progress.finished) {
      const edges = realEdges(machine)

      return {
        event: `Done · ${plural(new Set(progress.endings.map((ending) => ending.node)).size, "ending")}, ${edges.filter((id) => progress.traversed.has(id)).length}/${edges.length} transitions`,
        detail: "",
        tone: "done",
      }
    }

    if (exploreMode === "sequence")
      return {
        event: `Path ${progress.currentTag + 1} of ${paths.length} · ${paths[progress.currentTag]?.name ?? ""}`,
        detail: "",
        tone: "default",
      }
    const flying = exploreTimeline.moves.filter(
      (move) => !move.pseudo && move.t0 <= timeMs && timeMs < move.t1,
    ).length

    return {
      event:
        flying > 1
          ? `${flying} branches in flight`
          : flying === 1
            ? "1 branch in flight"
            : "waiting on services / timers",
      detail: "",
      tone: "default",
    }
  }

  const markers: BarMarker[] =
    travelTimeline && activeScenario && !exploreMode
      ? travelTimeline.groups.map((group) => ({
          label: activeScenario.steps[group.id]?.label ?? "",
          t0: group.t0,
          t1: group.t1,
          disruption: activeScenario.steps[group.id]?.disruption ?? false,
          ignored: activeScenario.steps[group.id]?.ignored ?? false,
        }))
      : []

  function renderMachine(entry: CatalogEntry): ReactElement {
    return (
      <button
        key={entry.key}
        className={`rx-machine ${machine?.entry.key === entry.key ? "is-active" : ""}`}
        type="button"
        aria-current={machine?.entry.key === entry.key ? "page" : undefined}
        title={entry.name}
        onClick={() => void selectMachine(entry.key)}
      >
        <span className="rx-machine-monogram" aria-hidden="true">
          {entry.name.slice(0, 2)}
        </span>
        <span className="rx-machine-name">{entry.name}</span>
        <span className="rx-machine-tail">
          {entry.error ? (
            <i className="rx-error-dot" title="Machine has an error" />
          ) : entry.scenarioCount === 0 ? (
            <i className="rx-warning-dot" title="No scenarios" />
          ) : null}
          <span className="rx-mono rx-small-count">{entry.scenarioCount}</span>
        </span>
      </button>
    )
  }

  function renderPath(path: PathFlow): ReactElement {
    const selected = path.id === pathId

    return (
      <article
        className={`rx-path-card ${selected ? "is-selected" : ""}`}
        key={path.id}
      >
        <button
          className="rx-path-trigger"
          type="button"
          aria-expanded={selected}
          onClick={() => choosePath(path)}
        >
          <span className="rx-path-heading">
            <strong>{path.name}</strong>
            <span className={`rx-ending-badge tone-${path.endingTone}`}>
              {path.endingLabel}
            </span>
          </span>
          <span className="rx-route">
            {path.route.map((chip, index) => (
              <Fragment key={`${chip.label}-${index}`}>
                {index > 0 && (
                  <ChevronRight
                    size={10}
                    className="rx-route-sep"
                    aria-hidden="true"
                  />
                )}
                <span className={`rx-route-chip tone-${chip.tone}`}>
                  {chip.label}
                </span>
              </Fragment>
            ))}
          </span>
          <span className="rx-path-meta">
            <span>
              <ShieldCheck size={13} />
              {plural(path.conditions.length, "condition")}
            </span>
            <span
              className={path.scenarios.length ? "is-covered" : "is-uncovered"}
            >
              <i />
              {path.scenarios.length
                ? `${path.scenarios.length} scenario${path.scenarios.length === 1 ? "" : "s"}`
                : "Not covered"}
            </span>
          </span>
        </button>
        {selected && (
          <div className="rx-path-body">
            <h3>Conditions</h3>
            {path.conditions.length ? (
              path.conditions.map((condition, index) => (
                <div
                  className="rx-condition"
                  key={`${condition.edgeId}-${index}`}
                >
                  <span>{condition.kind}</span>
                  <code>{condition.text}</code>
                </div>
              ))
            ) : (
              <p className="rx-muted">No additional conditions.</p>
            )}
            <h3>Scenarios</h3>
            {path.scenarios.map((scenario) => (
              <div className="rx-scenario-row" key={scenario.id}>
                <span>
                  <strong>{scenario.name}</strong>
                  <small>
                    {scenario.steps} steps · {timeLabel(scenario.virtualMs)}
                  </small>
                </span>
                <button
                  type="button"
                  aria-label={`Play ${scenario.name}`}
                  onClick={() => startScenario(path, scenario.id)}
                >
                  <Play size={13} />
                </button>
              </div>
            ))}
            {machine?.scenarios
              .filter((scenario) => scenario.status === "failed")
              .map((scenario) => (
                <p className="rx-failed-scenario" key={scenario.id}>
                  {scenario.name}: {scenario.error}
                </p>
              ))}
            {!path.scenarios.length && (
              <div className="rx-uncovered">
                <strong>Not covered by a scenario</strong>
                <small>Declared in code, but nothing proves it runs.</small>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(scenarioStub(machine!, path.id))
                      .then(() => setToast("Scenario stub copied"))
                  }}
                >
                  Copy scenario stub
                </button>
              </div>
            )}
          </div>
        )}
      </article>
    )
  }

  return (
    <div className="rx-root rx-explorer">
      <aside
        className={`rx-sidebar ${leftOpen ? "is-open" : ""}`}
        aria-label="Machines"
      >
        <div className="rx-brand">
          <span className="rx-brand-icon">
            <GitBranch size={17} />
          </span>
          <span>
            <strong>Relayweave</strong>
            <small>Statecharts · v{session?.version ?? "…"}</small>
          </span>
        </div>
        {source.links && source.links.length > 0 && (
          <nav className="rx-host-links" aria-label="Documentation">
            {source.links.map((link) => (
              <a key={link.href} href={link.href} target="_top">
                {link.label}
              </a>
            ))}
          </nav>
        )}
        <label className="rx-search">
          <Search size={14} />
          <input
            ref={searchRef}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search machines…"
            aria-label="Search machines"
          />
          <kbd>⌘K</kbd>
        </label>
        <div className="rx-catalogue">
          {session?.error ? (
            <p className="rx-catalogue-empty">Machines are unavailable.</p>
          ) : !catalog ? (
            <div className="rx-skeletons" aria-label="Loading machines">
              {Array.from({ length: 5 }, (_, index) => (
                <i key={index} />
              ))}
            </div>
          ) : (
            [...groups].map(([dir, items]) => (
              <section className="rx-folder" key={dir}>
                <button
                  type="button"
                  className="rx-folder-trigger"
                  aria-expanded={!closedFolders.has(dir)}
                  onClick={() =>
                    setClosedFolders((old) => {
                      const next = new Set(old)

                      if (next.has(dir)) next.delete(dir)
                      else next.add(dir)

                      return next
                    })
                  }
                >
                  {closedFolders.has(dir) ? (
                    <ChevronRight size={12} />
                  ) : (
                    <ChevronDown size={12} />
                  )}
                  <span>{dir || (root ?? "").replace(/^\.\//, "")}</span>
                  <small>{items.length}</small>
                </button>
                {!closedFolders.has(dir) && (
                  <div className="rx-folder-items">
                    {items.map(renderMachine)}
                  </div>
                )}
              </section>
            ))
          )}
        </div>
        <footer className="rx-sidebar-footer">
          {session?.command && source.mode === "embedded" && (
            <small className="rx-command-hint">
              Run it on your own machines:
            </small>
          )}
          {session?.command && (
            <div className="rx-command">
              <span>›_</span>
              {session.command}
            </div>
          )}
          <div className="rx-watch">
            {session?.error ? (
              <span className="rx-scan-failed">
                {session.error.kind === "config"
                  ? "Config invalid"
                  : "Scan failed"}
                {session.watching && " · waiting for a fix"}
              </span>
            ) : (
              <>
                {session?.watching && <span className="rx-live-dot" />}
                {session?.watching
                  ? `Watching ${root} · ${plural(catalog?.machines.length ?? 0, "machine")}`
                  : plural(catalog?.machines.length ?? 0, "machine")}
              </>
            )}
            <span className="rx-spacer" />
            {source.rescan && (
              <button
                type="button"
                aria-label="Rescan"
                disabled={rescanBusy}
                onClick={() => {
                  setRescanBusy(true)
                  void source
                    .rescan?.()
                    // A rejected rescan is a failed scan; the session reports it like a watched one.
                    .catch(() => undefined)
                    .then(() => refresh([], true))
                    .finally(() => setRescanBusy(false))
                }}
              >
                <RefreshCw size={14} />
              </button>
            )}
          </div>
        </footer>
      </aside>
      <main className="rx-main">
        <header className="rx-header">
          <button
            type="button"
            className="rx-mobile-menu"
            aria-label="Open machines"
            onClick={() => setLeftOpen(true)}
          >
            ☰
          </button>
          <nav className="rx-breadcrumb" aria-label="Breadcrumb">
            {machine ? (
              machine.entry.file.split("/").map((part, index, all) => (
                <span
                  key={`${part}-${index}`}
                  className={index === all.length - 1 ? "is-current" : ""}
                >
                  {index > 0 && <ChevronRight size={12} />}
                  {index === all.length - 1 ? machine.entry.name : part}
                </span>
              ))
            ) : (
              <span>{root ?? ""}</span>
            )}
          </nav>
          {machine && (
            <>
              <i className="rx-header-divider" />
              <div className="rx-counts">
                <span>{plural(machine.analysis.counts.states, "state")}</span>
                <span>{plural(machine.analysis.counts.endings, "ending")}</span>
                <span>{plural(machine.analysis.counts.guards, "guard")}</span>
                <button
                  type="button"
                  className="rx-disruption-badge"
                  onClick={() => setTab("disruptions")}
                >
                  {plural(machine.analysis.counts.disruptions, "disruption")}
                </button>
              </div>
            </>
          )}
          <span className="rx-spacer" />
          {source.liveSessionHref && (
            <a className="rx-live-link" href={source.liveSessionHref}>
              Live session
            </a>
          )}
          {source.loadSource && machine && !machine.entry.error && (
            <button
              type="button"
              className="rx-code-toggle"
              aria-pressed={codeOpen}
              onClick={() => setCodeOpen(!codeOpen)}
            >
              <Code size={14} />
              Code
            </button>
          )}
          {source.openFile && machine && (
            <button
              className="rx-open-file"
              type="button"
              onClick={() => openFile(machine.entry)}
            >
              <ExternalLink size={14} />
              {basename(machine.entry.file)}
            </button>
          )}
          <button
            type="button"
            className="rx-mobile-menu"
            aria-label="Open flows"
            onClick={() => setRightOpen(true)}
          >
            Flows
          </button>
        </header>
        {(actionError || (loadError && machine)) && (
          <p className="rx-load-error" role="alert">
            {actionError || loadError}
            {actionError && (
              <button
                type="button"
                className="rx-dismiss"
                aria-label="Dismiss"
                onClick={() => setActionError("")}
              >
                <X size={12} />
              </button>
            )}
          </p>
        )}
        <div className="rx-workspace">
          <section className="rx-canvas-wrap" aria-label="Statechart canvas">
            {session?.error ? (
              <div className="rx-center-state rx-error-state">
                <strong>
                  {session.error.kind === "config"
                    ? "statecharts.config.json is invalid"
                    : "Could not scan for statecharts"}
                </strong>
                <code>{session.error.message}</code>
                <span>
                  {session.watching
                    ? "Fix it and save: the explorer recovers without a restart."
                    : "Fix it and restart the command."}
                </span>
              </div>
            ) : !catalog || busy ? (
              <div className="rx-center-state">
                <span className="rx-spinner" />
                <strong>Scanning{root ? ` ${root}` : ""}…</strong>
              </div>
            ) : loadError && !machine ? (
              <div className="rx-center-state rx-error-state">
                <strong>
                  {failedEntry
                    ? `Could not compile ${failedEntry.name}`
                    : "Unable to load machine"}
                </strong>
                <code>{loadError}</code>
                {failedEntry && (
                  <span>
                    {failedEntry.error?.file ?? failedEntry.file}:
                    {failedEntry.error?.line ?? failedEntry.line}
                  </span>
                )}
                {failedEntry && source.openFile && (
                  <button
                    className="rx-open-file"
                    type="button"
                    onClick={() => openFile(failedEntry)}
                  >
                    <ExternalLink size={14} />
                    Open file
                  </button>
                )}
              </div>
            ) : !machine ? (
              catalog.machines.length === 0 ? (
                <div className="rx-center-state">
                  <GitBranch size={30} />
                  <strong>
                    {session?.rootExists === false
                      ? `The scan root ${root} does not exist`
                      : `No statecharts found in ${root}`}
                  </strong>
                  <span>
                    {session?.rootExists === false ? "Expected" : "Scanned"}{" "}
                    <code>{catalog.pattern}</code>
                  </span>
                  <span>
                    Machine files end in <code>.machine.ts</code>. To scan
                    another directory, set <code>root</code> in{" "}
                    <code>statecharts.config.json</code> or pass{" "}
                    <code>--root</code>.
                  </span>
                  <a href={cliDocsHref}>How to configure the scan root</a>
                </div>
              ) : (
                <div className="rx-center-state">
                  <strong>Select a statechart</strong>
                  <span>Choose a machine from the catalogue.</span>
                </div>
              )
            ) : machine.entry.error ? (
              <div className="rx-center-state rx-error-state">
                <strong>Could not compile {machine.entry.name}</strong>
                <code>{machine.entry.error.message}</code>
                <span>
                  {machine.entry.error.file ?? machine.entry.file}:
                  {machine.entry.error.line ?? machine.entry.line}
                </span>
                {source.openFile && (
                  <button
                    className="rx-open-file"
                    type="button"
                    onClick={() => openFile(machine.entry)}
                  >
                    <ExternalLink size={14} />
                    Open file
                  </button>
                )}
              </div>
            ) : !layout || !scene ? (
              <div className="rx-center-state">
                <span className="rx-spinner" />
                <strong>Laying out {machine.entry.name}…</strong>
              </div>
            ) : (
              <ExplorerCanvas
                machine={machine}
                layout={layout}
                scene={scene}
                pathId={pathId}
                stateId={stateId}
                layers={layers}
                focus={focus}
                motion={motion}
                exploring={exploring !== null}
                onSelectState={selectState}
                onSelectTransition={source.loadSource ? setEdgeId : undefined}
                {...(uncovered ? { uncovered } : {})}
                onSelectPath={(id) => {
                  const path = paths.find((item) => item.id === id)

                  if (path) choosePath(path)
                  setTab("paths")
                }}
                onLayersChange={setLayers}
                onFocusChange={setFocus}
                onExplore={toggleExplore}
              />
            )}
          </section>
          <aside
            className={`rx-flows ${rightOpen ? "is-open" : ""}`}
            aria-label="Flows"
          >
            {exploring && exploreTimeline && scene && machine ? (
              <ExplorePanel
                clock={clock}
                timeline={exploreTimeline}
                mode={exploring.mode}
                machine={machine}
                scene={scene}
                onMode={chooseExploreMode}
                onExit={toggleExplore}
              />
            ) : (
              <>
                <div
                  className="rx-tabs"
                  role="tablist"
                  aria-label="Flow categories"
                >
                  {flowTabs.map(({ id, label, count }, index) => (
                    <button
                      key={id}
                      ref={(element) => {
                        tabRefs.current[index] = element
                      }}
                      id={`rx-tab-${id}`}
                      className={tab === id ? "is-active" : ""}
                      type="button"
                      role="tab"
                      aria-selected={tab === id}
                      aria-controls="rx-flow-content"
                      tabIndex={tab === id ? 0 : -1}
                      onClick={() => setTab(id)}
                      onKeyDown={(event) => {
                        if (
                          event.key !== "ArrowLeft" &&
                          event.key !== "ArrowRight"
                        )
                          return
                        event.preventDefault()
                        const next =
                          (index +
                            (event.key === "ArrowRight"
                              ? 1
                              : tabOptions.length - 1)) %
                          tabOptions.length

                        setTab(tabOptions[next]!.id)
                        tabRefs.current[next]?.focus()
                      }}
                    >
                      {label}
                      <small>{count}</small>
                    </button>
                  ))}
                </div>
                <div
                  className="rx-flow-content"
                  id="rx-flow-content"
                  role="tabpanel"
                  aria-labelledby={`rx-tab-${tab}`}
                >
                  {tab === "paths" &&
                    machine &&
                    (paths.length === 0 ? (
                      <div className="rx-empty-panel">
                        <p>
                          No route reaches an ending: this machine has no final
                          states, or a region that can never finish.
                        </p>
                        {recordedScenarios.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setTab("scenarios")}
                          >
                            Play its{" "}
                            {plural(recordedScenarios.length, "scenario")}
                          </button>
                        )}
                      </div>
                    ) : (
                      <>
                        <p className="rx-routes-note">
                          Representative routes: one shortest route per ending
                          and disruption, not every possible path. The Scenarios
                          tab shows which transitions recordings cover.
                        </p>
                        {machine.analysis.truncated && (
                          <p className="rx-truncated">
                            Some declared routes may be omitted because path
                            analysis reached its search budget.
                          </p>
                        )}
                        {paths.length > 25
                          ? groupPaths(paths).map(([ending, items]) => (
                              <details
                                key={ending}
                                className="rx-ending-group"
                                open
                              >
                                <summary>
                                  {ending}
                                  <span>{items.length}</span>
                                </summary>
                                {items.map(renderPath)}
                              </details>
                            ))
                          : paths.map(renderPath)}
                      </>
                    ))}
                  {tab === "scenarios" && machine && coverage && (
                    <>
                      <section
                        className="rx-coverage"
                        aria-label="Transition coverage"
                      >
                        <strong>
                          {coverage.covered.length} / {coverage.total}
                          <small> transitions covered</small>
                        </strong>
                        <i>
                          <b
                            style={{
                              width: `${coverage.total ? Math.round((coverage.covered.length / coverage.total) * 100) : 0}%`,
                            }}
                          />
                        </i>
                        <small>
                          Taken by at least one recorded scenario, whether or
                          not a representative route includes them.
                        </small>
                      </section>
                      {machine.scenarios.length === 0 && (
                        <div className="rx-empty-panel">
                          <p>No scenarios are recorded for this machine.</p>
                        </div>
                      )}
                      {machine.scenarios.map((scenario) =>
                        scenario.status === "recorded" ? (
                          <div
                            className={`rx-scenario-row rx-scenario-item ${scenario.id === scenarioId ? "is-current" : ""}`}
                            key={scenario.id}
                          >
                            <span>
                              <strong>{scenario.name}</strong>
                              <small>
                                {plural(scenario.steps.length - 1, "step")} ·{" "}
                                {plural(scenario.edgeIds.length, "transition")}{" "}
                                · {timeLabel(scenario.virtualMs)}
                              </small>
                              {scenario.steps.some((item) => item.ignored) && (
                                <small
                                  className="rx-ignored-steps"
                                  title="These events matched no transition in the state the machine was in, so they changed nothing."
                                >
                                  <TriangleAlert size={11} /> Ignored:{" "}
                                  {scenario.steps
                                    .filter((item) => item.ignored)
                                    .map(
                                      (item) =>
                                        `${item.label} (step ${item.index})`,
                                    )
                                    .join(", ")}
                                </small>
                              )}
                            </span>
                            <button
                              type="button"
                              aria-label={`Play ${scenario.name}`}
                              onClick={() => playScenario(scenario)}
                            >
                              <Play size={13} />
                            </button>
                          </div>
                        ) : (
                          <p className="rx-failed-scenario" key={scenario.id}>
                            {scenario.name}: {scenario.error}
                          </p>
                        ),
                      )}
                      {coverage.uncovered.length > 0 && (
                        <section
                          className="rx-uncovered-list"
                          aria-label="Uncovered transitions"
                        >
                          <h3>Not taken by any scenario</h3>
                          {coverage.uncovered.map((id) => {
                            const edge = machine.graph.edges.find(
                              (item) => item.id === id,
                            )!
                            const nodeKey = (nodeId: string) =>
                              machine.graph.nodes.find(
                                (node) => node.id === nodeId,
                              )?.key ?? nodeId

                            return (
                              <button
                                type="button"
                                key={id}
                                className="rx-flow-item"
                                onClick={() => {
                                  setEdgeId(id)
                                  setStateId(edge.source)

                                  if (source.loadSource) setCodeOpen(true)
                                }}
                              >
                                <span>
                                  <strong className="rx-mono">
                                    {edge.kind === "event"
                                      ? edge.event
                                      : edge.kind}
                                    {edge.guard
                                      ? ` [${guardLabel(edge.guard)}]`
                                      : ""}
                                  </strong>
                                  <small className="rx-mono">
                                    {nodeKey(edge.source)}
                                    {edge.targets.length
                                      ? ` → ${edge.targets.map(nodeKey).join(", ")}`
                                      : " (no target)"}
                                  </small>
                                </span>
                              </button>
                            )
                          })}
                        </section>
                      )}
                    </>
                  )}
                  {tab === "disruptions" &&
                    machine?.analysis.disruptions.map((item) => (
                      <button
                        key={item.edgeId}
                        type="button"
                        className="rx-flow-item rx-disruption-item"
                        onClick={() => {
                          const path = paths.find((candidate) =>
                            candidate.edgeIds.includes(item.edgeId),
                          )

                          if (path) choosePath(path)
                          setTab("paths")
                        }}
                      >
                        <span className="rx-item-icon rx-orange">
                          <Zap size={14} />
                        </span>
                        <span>
                          <strong className="rx-mono">{item.event}</strong>
                          <small className="rx-mono">
                            {item.from} → {item.to}
                          </small>
                          <small>{item.why}</small>
                        </span>
                      </button>
                    ))}
                  {tab === "detours" &&
                    machine?.analysis.detours.map((item) => (
                      <div key={item.edgeId} className="rx-flow-item">
                        <span className="rx-item-icon">
                          <Undo2 size={14} />
                        </span>
                        <span>
                          <strong className="rx-mono">{item.event}</strong>
                          <small className="rx-mono">
                            {item.from} → {item.to}
                          </small>
                          {item.loops && <small>may repeat</small>}
                        </span>
                      </div>
                    ))}
                </div>
              </>
            )}
          </aside>
        </div>
        {codeOpen && source.loadSource && machine && !machine.entry.error && (
          <CodePanel
            state={codeState}
            subject={codeRange?.subject ?? ""}
            highlight={codeRange?.range ?? null}
            onClose={() => setCodeOpen(false)}
          />
        )}
        <ScenarioBar
          clock={clock}
          timeline={timeline}
          kind={exploring ? "explore" : "travel"}
          markers={markers}
          describe={exploring ? describeExplore : describeTravel}
          emptyMessage={
            recordedScenarios.length === 0
              ? "No recorded scenarios"
              : selectedPath && selectedPath.scenarios.length === 0
                ? `Route “${selectedPath.name}” is not covered by a recorded scenario yet`
                : "Pick a scenario to play"
          }
          tokenStyle={tokenStyle}
          keepTrail={keepTrail}
          onTokenStyle={setTokenStyle}
          onKeepTrail={setKeepTrail}
        />
      </main>
      <dialog
        ref={dialogRef}
        className="rx-command-dialog"
        onClose={() => setCommandOpen(false)}
      >
        <div className="rx-command-heading">
          <Search size={16} />
          <input
            ref={searchRef}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              const first = entries[0]

              if (event.key !== "Enter" || !first) return
              event.preventDefault()
              void selectMachine(first.key)
            }}
            placeholder="Search machines…"
            aria-label="Command search"
          />
          <button
            type="button"
            aria-label="Close"
            onClick={() => setCommandOpen(false)}
          >
            <X size={16} />
          </button>
        </div>
        {commandOpen && (
          <div className="rx-command-results">{entries.map(renderMachine)}</div>
        )}
      </dialog>
      {toast && (
        <div className="rx-toast" role="status">
          {toast}
        </div>
      )}
      <div className="rx-sr-only" aria-live="polite" aria-atomic="true">
        {selectedPath
          ? `Path selected: ${selectedPath.name}, ends in ${selectedPath.endingLabel}, ${selectedPath.scenarios.length ? `${selectedPath.scenarios.length} scenarios` : "not covered"}`
          : ""}
      </div>
    </div>
  )
}

function groupPaths(paths: readonly PathFlow[]): [string, PathFlow[]][] {
  const groups = new Map<string, PathFlow[]>()

  for (const path of paths)
    groups.set(path.endingLabel, [
      ...(groups.get(path.endingLabel) ?? []),
      path,
    ])

  return [...groups]
}
