import type {
  GraphModel,
  GraphNode,
  InspectionEvent,
} from "@relayweave/statecharts"
import { ReactFlow, ReactFlowProvider, useReactFlow } from "@xyflow/react"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react"
import { transitionText, type GraphLayout } from "../graph-layout.js"
import { useExplorerRuntime, type ExplorerRuntime } from "../runtime.js"
import { fitViewport, fitZoom, revealCenter } from "./fit.js"
import { describeDecision, latestTransitionBatch } from "./decisions.js"
import { canvasProblem } from "./diagnostics.js"
import { SelectedDetails } from "./selection-details.js"
import { nodeTypes } from "./state-node.js"
import { palettes, type LiveTheme } from "./theme.js"
import { edgeTypes } from "./transition-edge.js"
import type { FlowStateNode, FlowTransition, GraphSelection } from "./types.js"

// Layout is the expensive step, so each runtime remembers the result per graph.
const layoutCaches = new WeakMap<
  ExplorerRuntime["layout"],
  WeakMap<GraphModel, Promise<GraphLayout>>
>()

function cachedLayout(
  runtime: ExplorerRuntime,
  graph: GraphModel,
): Promise<GraphLayout> {
  let cache = layoutCaches.get(runtime.layout)

  if (!cache) {
    cache = new WeakMap()
    layoutCaches.set(runtime.layout, cache)
  }

  let layout = cache.get(graph)

  if (!layout) {
    layout = runtime.layout(graph)
    cache.set(graph, layout)
  }

  return layout
}

function graphStateNames(graph: GraphModel): ReadonlyMap<string, string> {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const names = new Map<string, string>()

  for (const node of graph.nodes) {
    let path = ""
    let current: GraphNode | undefined = node

    while (current) {
      path = path ? `${current.key} / ${path}` : current.key
      current =
        current.parent === undefined ? undefined : byId.get(current.parent)
    }

    names.set(node.id, path)
  }

  return names
}

function CanvasContent(props: StatechartCanvasProps) {
  const {
    graph,
    active,
    selected,
    onSelect,
    records = [],
    highlightedTransitions,
    ariaLabel = "Statechart graph",
    modeLabel = "Expanded statechart graph",
    theme = "dark",
    height,
    zoomOnScroll = true,
    maxZoom = 2,
    minFitZoom,
    fitHeight,
  } = props
  const runtime = useExplorerRuntime()
  const palette = palettes[theme]
  const [layoutState, setLayoutState] = useState<{
    readonly graph: GraphModel
    readonly layout: GraphLayout
  } | null>(null)
  const [errorState, setErrorState] = useState<{
    readonly graph: GraphModel
    readonly message: string
  } | null>(null)
  const layout = layoutState?.graph === graph ? layoutState.layout : null
  const error = errorState?.graph === graph ? errorState.message : null
  const graphBounds = useMemo(() => {
    if (!layout) return null
    let x = 0
    let y = 0
    let right = layout.width
    let bottom = layout.height

    for (const route of layout.edges) {
      for (const point of route.points) {
        x = Math.min(x, point.x)
        y = Math.min(y, point.y)
        right = Math.max(right, point.x)
        bottom = Math.max(bottom, point.y)
      }

      if (route.label) {
        x = Math.min(x, route.label.x)
        y = Math.min(y, route.label.y)
        right = Math.max(right, route.label.x + route.label.width)
        bottom = Math.max(bottom, route.label.y + route.label.height)
      }
    }

    return { x, y, width: right - x, height: bottom - y }
  }, [layout])
  const [expanded, setExpanded] = useState(false)
  const [flowWidth, setFlowWidth] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const flowWrapRef = useRef<HTMLDivElement>(null)
  const expandButtonRef = useRef<HTMLButtonElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const focusedStateRef = useRef<string | null>(null)
  const select = useCallback(
    (selection: GraphSelection) => onSelect(selection),
    [onSelect],
  )
  const openExpanded = useCallback(() => {
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : expandButtonRef.current
    setExpanded(true)
  }, [])
  const closeExpanded = useCallback(() => {
    setExpanded(false)
    requestAnimationFrame(() =>
      (returnFocusRef.current?.isConnected
        ? returnFocusRef.current
        : expandButtonRef.current
      )?.focus(),
    )
  }, [])
  const flow = useReactFlow()
  const fitCanvas = useCallback(
    (duration = 0) => {
      if (!graphBounds) return
      const state =
        focusedStateRef.current === null
          ? undefined
          : layout?.nodes.find((node) => node.id === focusedStateRef.current)

      if (state) {
        void flow.fitBounds(
          { ...state.absolute, width: state.width, height: state.height },
          { padding: 0.18, duration },
        )
      } else if (minFitZoom !== undefined && flowWrapRef.current) {
        const { width, height: wrapHeight } =
          flowWrapRef.current.getBoundingClientRect()

        void flow.setViewport(
          fitViewport(
            graphBounds,
            { width, height: wrapHeight },
            { padding: fitPadding, minZoom: minFitZoom, maxZoom },
          ),
          { duration },
        )
      } else {
        void flow.fitBounds(graphBounds, { padding: 0.08, duration })
      }
    },
    [layout, graphBounds, flow, minFitZoom, maxZoom],
  )

  useEffect(() => {
    focusedStateRef.current = null
    let live = true

    void cachedLayout(runtime, graph).then(
      (result) => {
        if (live) setLayoutState({ graph, layout: result })
      },
      (cause: unknown) => {
        if (live)
          setErrorState({
            graph,
            message: cause instanceof Error ? cause.message : String(cause),
          })
      },
    )

    return () => {
      live = false
    }
  }, [graph, runtime])
  const decisions = useMemo(
    () =>
      new Map(
        graph.edges.map((edge) => [
          edge.id,
          describeDecision(edge.id, records),
        ]),
      ),
    [graph.edges, records],
  )
  const highlighted = useMemo(
    () =>
      new Set(highlightedTransitions ?? latestTransitionBatch(graph, records)),
    [graph, highlightedTransitions, records],
  )
  const childIds = useMemo(
    () =>
      new Set(
        graph.nodes.flatMap((node) =>
          node.parent === undefined ? [] : [node.parent],
        ),
      ),
    [graph.nodes],
  )
  const stateNames = useMemo(() => graphStateNames(graph), [graph])

  // A graph held at `minFitZoom` is panned, so keep the active leaf states in view. This runs
  // in the commit that changes the active configuration, before the browser paints it.
  const activeKey = active.join("\n")

  useLayoutEffect(() => {
    if (
      minFitZoom === undefined ||
      !layout ||
      !flow.viewportInitialized ||
      !flowWrapRef.current ||
      focusedStateRef.current !== null
    )
      return
    const target = revealCenter(
      layout.nodes
        .filter((state) => active.includes(state.id) && !childIds.has(state.id))
        .map((state) => ({
          ...state.absolute,
          width: state.width,
          height: state.height,
        })),
      flow.getViewport(),
      flowWrapRef.current.getBoundingClientRect(),
      fitPadding,
    )

    // A straight pan: the default arc zooms out and back in, which shrinks the labels mid-move.
    if (target)
      void flow.setCenter(target.x, target.y, {
        zoom: flow.getViewport().zoom,
        duration: 250,
        interpolate: "linear",
      })
    // Only a change of the active configuration moves the view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, layout])
  const nodes = useMemo<FlowStateNode[]>(
    () =>
      layout
        ? layout.nodes.map(
            (state) =>
              ({
                id: state.id,
                type: "state",
                position: state.position,
                width: state.width,
                height: state.height,
                ...(state.parentId
                  ? { parentId: state.parentId, extent: "parent" as const }
                  : {}),
                data: {
                  state,
                  active: active.includes(state.id),
                  container: childIds.has(state.id),
                  initial: state.parentId
                    ? graph.nodes.find((node) => node.id === state.parentId)
                        ?.initial === state.node.key
                    : false,
                  selected:
                    selected?.type === "node" && selected.id === state.id,
                  stateNames,
                  onSelect: select,
                  decisions,
                },
                ariaLabel: `${state.node.type} state ${state.node.key}${active.includes(state.id) ? ", active" : ""}`,
                zIndex: childIds.has(state.id) ? 0 : 2,
              }) as FlowStateNode,
          )
        : [],
    [
      layout,
      active,
      graph.nodes,
      selected,
      select,
      decisions,
      childIds,
      stateNames,
    ],
  )
  const edges = useMemo<FlowTransition[]>(
    () =>
      layout
        ? layout.edges.map((route) => ({
            id: route.id,
            source: route.sourceId,
            target: route.targetId,
            sourceHandle: route.sourceHandle,
            targetHandle: route.targetHandle,
            type: "transition",
            data: {
              route,
              selected:
                selected?.type === "edge" &&
                selected.id === route.transition.id,
              highlighted: highlighted.has(route.transition.id),
              decision: decisions.get(route.transition.id) ?? "NOT OBSERVED",
              palette,
              onSelect: select,
            },
            ariaLabel: transitionText(route.transition).event,
            markerEnd: {
              type: "arrowclosed",
              color: highlighted.has(route.transition.id)
                ? palette.highlighted
                : palette.edge,
            },
          }))
        : [],
    [layout, selected, highlighted, decisions, select, palette],
  )

  useEffect(() => {
    if (
      !layout ||
      !flow.viewportInitialized ||
      !flowWrapRef.current ||
      typeof ResizeObserver === "undefined"
    )
      return
    let previous = ""
    let frame = 0
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      setFlowWidth(entry.contentRect.width)
      const size = `${entry.contentRect.width}:${entry.contentRect.height}`

      if (size === previous) return
      previous = size
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => fitCanvas())
    })

    observer.observe(flowWrapRef.current)

    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [layout, flow, fitCanvas])
  useEffect(() => {
    if (
      process.env.NODE_ENV === "production" ||
      !layout ||
      !flowWrapRef.current ||
      !rootRef.current ||
      typeof ResizeObserver === "undefined"
    )
      return
    const root = rootRef.current
    let reported = false
    const observer = new ResizeObserver(() => {
      const problem = reported ? null : canvasProblem(root)

      if (!problem) return
      reported = true

      if (runtime.warn) runtime.warn(problem)
      else console.warn(`[relayweave] ${problem}`)
    })

    observer.observe(flowWrapRef.current)

    return () => observer.disconnect()
  }, [layout, runtime])
  useEffect(() => {
    if (!expanded || !rootRef.current) return
    const previousOverflow = document.body.style.overflow

    document.body.style.overflow = "hidden"
    rootRef.current.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        closeExpanded()

        return
      }

      if (event.key !== "Tab" || !rootRef.current) return
      const focusable = Array.from(
        rootRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter(
        (element) =>
          element.tabIndex >= 0 && element.getClientRects().length > 0,
      )

      if (focusable.length === 0) {
        event.preventDefault()
        rootRef.current.focus()

        return
      }

      const first = focusable[0]!
      const last = focusable[focusable.length - 1]!

      if (
        event.shiftKey &&
        (document.activeElement === first ||
          document.activeElement === rootRef.current)
      ) {
        event.preventDefault()
        last.focus()
      } else if (
        !event.shiftKey &&
        (document.activeElement === last ||
          !rootRef.current.contains(document.activeElement))
      ) {
        event.preventDefault()
        first.focus()
      }
    }

    window.addEventListener("keydown", onKey)

    return () => {
      window.removeEventListener("keydown", onKey)
      document.body.style.overflow = previousOverflow
    }
  }, [expanded, closeExpanded])
  // With `fitHeight` the canvas is as tall as the graph is at the zoom its width allows.
  const fitted =
    fitHeight && minFitZoom !== undefined
      ? graphBounds && flowWidth > 0
        ? Math.round(
            fitZoom(graphBounds, flowWidth, {
              padding: fitPadding,
              minZoom: minFitZoom,
              maxZoom,
            }) *
              graphBounds.height +
              2 * fitPadding +
              toolbarHeight +
              (selected ? detailsHeight : 0),
          )
        : fitHeight.min
      : undefined
  const canvasStyle: CSSProperties | undefined =
    fitted !== undefined && fitHeight
      ? ({
          "--rw-canvas-height": `${Math.min(fitHeight.max, Math.max(fitHeight.min, fitted))}px`,
          "--rw-canvas-min-height": "0px",
        } as CSSProperties)
      : height === undefined
        ? undefined
        : ({ "--rw-canvas-height": heightValue(height) } as CSSProperties)
  const fit = () => {
    focusedStateRef.current = null
    fitCanvas(180)
  }

  const canvas = (
    <>
      <div className="rw-toolbar">
        <span className="rw-mode">{modeLabel}</span>
        {selected?.type === "node" ? (
          <button
            type="button"
            onClick={() => {
              focusedStateRef.current = selected.id
              fitCanvas(180)
            }}
          >
            Focus state
          </button>
        ) : null}
        <button type="button" onClick={fit}>
          Fit
        </button>
        <button type="button" onClick={() => void flow.zoomOut()}>
          −
        </button>
        <button type="button" onClick={() => void flow.zoomTo(1)}>
          100%
        </button>
        <button type="button" onClick={() => void flow.zoomIn()}>
          +
        </button>
        {!expanded ? (
          <button
            ref={expandButtonRef}
            type="button"
            onClick={openExpanded}
            aria-label={`Expand ${ariaLabel.toLowerCase()} · ${modeLabel}`}
          >
            Expand ↗
          </button>
        ) : null}
      </div>
      {error ? (
        <div className="rw-layout-error" role="alert">
          Graph layout failed: {error}
        </div>
      ) : !layout ? (
        <div className="rw-layout-pending" role="status">
          Calculating statechart geometry…
        </div>
      ) : (
        <div ref={flowWrapRef} className="rw-flow-wrap">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodeClick={(_, node) => select({ type: "node", id: node.id })}
            onEdgeClick={(_, edge) => {
              const route = layout.edges.find(
                (candidate) => candidate.id === edge.id,
              )

              if (route) select({ type: "edge", id: route.transition.id })
            }}
            onPaneClick={() => onSelect(null)}
            nodesDraggable={false}
            proOptions={{ hideAttribution: true }}
            zoomOnScroll={zoomOnScroll || expanded}
            preventScrolling={zoomOnScroll || expanded}
            minZoom={0.12}
            maxZoom={maxZoom}
            aria-label={ariaLabel}
          />
        </div>
      )}
      {selected ? (
        <SelectedDetails
          graph={graph}
          selected={selected}
          records={records}
          onSelect={select}
          onClose={() => onSelect(null)}
        />
      ) : null}
    </>
  )

  return (
    <>
      {expanded ? (
        <div
          className="rw-modal-backdrop"
          aria-hidden="true"
          onMouseDown={closeExpanded}
        />
      ) : null}
      <div
        ref={rootRef}
        className={`rw-canvas ${expanded ? "rw-expanded" : ""}`}
        data-theme={theme}
        style={canvasStyle}
        tabIndex={expanded ? -1 : undefined}
        role={expanded ? "dialog" : undefined}
        aria-modal={expanded || undefined}
        aria-label={expanded ? `${ariaLabel} · ${modeLabel}` : undefined}
      >
        {expanded ? (
          <button
            type="button"
            className="rw-exit-expanded"
            onClick={closeExpanded}
          >
            Close expanded graph · Esc
          </button>
        ) : null}
        {canvas}
      </div>
    </>
  )
}

export type StatechartCanvasProps = {
  readonly graph: GraphModel
  readonly active: readonly string[]
  readonly selected: GraphSelection | null
  readonly onSelect: (selection: GraphSelection | null) => void
  /** Records that explain decisions on transitions; the newest settled step is highlighted. */
  readonly records?: readonly InspectionEvent[]
  /** Transition ids to highlight instead of those derived from `records`. */
  readonly highlightedTransitions?: readonly string[]
  readonly ariaLabel?: string
  readonly modeLabel?: string
  readonly theme?: LiveTheme
  /** Canvas height in pixels, or any CSS length. Default: `clamp(380px, 58vh, 760px)`. */
  readonly height?: number | string
  /** Set `false` for graphs embedded in a scrolling page so the wheel scrolls the page. */
  readonly zoomOnScroll?: boolean
  /**
   * `Fit` never zooms out below this, so labels stay readable. A wider graph is
   * panned instead. Setting it also fits with fixed padding rather than a fraction.
   */
  readonly minFitZoom?: number
  /**
   * Size the canvas to the graph's shape at the zoom its width allows, within
   * these bounds in pixels. Needs `minFitZoom`; replaces `height`.
   */
  readonly fitHeight?: { readonly min: number; readonly max: number }
  /** Highest zoom, which `Fit` also respects. Default: 2. Use 1 so small graphs are never enlarged. */
  readonly maxZoom?: number
}

const fitPadding = 16
const toolbarHeight = 42
const detailsHeight = 240

const heightValue = (height: number | string): string =>
  typeof height === "number" ? `${height}px` : height

export function StatechartCanvas(props: StatechartCanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasContent {...props} />
    </ReactFlowProvider>
  )
}
