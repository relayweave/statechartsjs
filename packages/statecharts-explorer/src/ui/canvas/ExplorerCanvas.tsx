import {
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
  type Edge,
  type EdgeProps,
  type EdgeTypes,
  type Node,
  type NodeProps,
  type NodeTypes,
} from "@xyflow/react"
import { Scan, Sparkles, X, Zap } from "lucide-react"
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react"
import type { GraphEdge } from "@relayweave/statecharts"
import {
  guardLabel,
  type ExplorerMachine,
  type LayerState,
  type TokenStyle,
} from "../../index.js"
import { TimelineClock } from "../../motion/clock.js"
import { frameAt, type MotionFrame, type RingTone } from "../../motion/frame.js"
import type { MotionScene } from "../../motion/scene.js"
import type { Timeline } from "../../motion/timeline.js"
import {
  explorerScopeMetrics,
  scopedHandlers,
  transitionText,
  type GraphLayout,
  type LayoutState,
  type LayoutTransition,
} from "../graph-layout.js"
import { useClockState } from "../motion-hooks.js"
import { MotionLayer } from "./MotionLayer.js"

/** Short graph label: `error`, `done`, `after 2s`, or `EVENT [guard]`. */
function eventLabel(transition: GraphEdge, guards: boolean): string {
  const event =
    transition.kind === "after"
      ? `after ${typeof transition.delay === "number" && transition.delay >= 1000 ? `${transition.delay / 1000}s` : `${transition.delay ?? "?"}ms`}`
      : transition.kind === "error"
        ? "error"
        : transition.kind === "done"
          ? "done"
          : transitionText(transition).event

  return [
    event,
    ...(guards && transition.guard
      ? [`[${guardLabel(transition.guard)}]`]
      : []),
  ].join(" ")
}

type ScopedHandler = {
  readonly edgeId: string
  readonly label: string
  readonly targets: string
  readonly kind: "normal" | "disruption" | "detour"
  readonly onPath: boolean
  readonly dim: boolean
  /** No recorded scenario takes this transition. */
  readonly uncovered: boolean
}

/** A timeline playing on the canvas: scenario travel or Explore. */
export interface CanvasMotion {
  readonly clock: TimelineClock
  readonly timeline: Timeline
  readonly kind: "travel" | "explore"
  readonly tokenStyle: TokenStyle
  readonly keepTrail: boolean
  readonly reduced: boolean
}

export interface ExplorerCanvasProps {
  readonly machine: ExplorerMachine
  readonly layout: GraphLayout
  readonly scene: MotionScene
  readonly pathId: string | null
  readonly stateId: string | null
  readonly layers: LayerState
  readonly focus: boolean
  readonly motion: CanvasMotion | null
  readonly exploring: boolean
  readonly onSelectState: (id: string | null) => void
  readonly onSelectPath: (id: string) => void
  readonly onLayersChange: (layers: LayerState) => void
  readonly onFocusChange: (focus: boolean) => void
  readonly onExplore: () => void
  /** Transitions no recorded scenario takes; highlighted while nothing plays. */
  readonly uncovered?: ReadonlySet<string>
  /** Selects a transition from the selected state's lists. */
  readonly onSelectTransition?: (id: string) => void
}

type NodeMotion = {
  readonly status: "active" | "visited" | "idle"
  readonly tone: RingTone
  /** Explore visit count. */
  readonly heat: number
  /** Explore finished without this state on any route to an ending. */
  readonly never: boolean
  readonly transform: string
  readonly hot: readonly string[]
  readonly unreached: readonly string[]
}
type CanvasNodeFields = {
  readonly path: boolean
  readonly dim: boolean
  readonly selected: boolean
  readonly hovered: boolean
  readonly hidden: boolean
  readonly parallel: boolean
  readonly initial: boolean
  readonly region?: boolean
  readonly scoped?: readonly ScopedHandler[]
  readonly scopedOverflow?: number
  readonly motion?: NodeMotion
  readonly onSelect: (id: string) => void
}
type CanvasNodeData =
  | (CanvasNodeFields & { readonly start: true; readonly state?: never })
  | (CanvasNodeFields & { readonly start?: false; readonly state: LayoutState })
type CanvasEdgeData = {
  readonly route: LayoutTransition
  readonly kind: "normal" | "disruption" | "detour"
  readonly color: string
  readonly onPath: boolean
  readonly dim: boolean
  readonly guards: boolean
  readonly hot?: boolean
  readonly unreached?: boolean
}
type FlowNode = Node<CanvasNodeData>
type FlowEdge = Edge<CanvasEdgeData>

const idleClock = new TimelineClock()

function StateNode({ id, data }: NodeProps<FlowNode>): ReactElement {
  if (data.start)
    return (
      <div className="rx-start-node" aria-label="START">
        <span />
        START
      </div>
    )

  const state = data.state
  const node = state.node
  const motion = data.motion
  const compound =
    node.type === "compound" || node.type === "parallel" || state.height > 90
  const history = node.type === "history" || node.history !== undefined
  const classes = [
    "rx-state-node",
    history ? "rx-state-history" : `rx-state-${node.type}`,
    data.path && "is-path",
    data.dim && "is-dim",
    data.selected && "is-selected",
    data.hovered && "is-hovered",
    data.hidden && "is-hidden",
    data.parallel && "is-parallel",
    motion && motion.status !== "idle" && `motion-${motion.status}`,
    motion && motion.status !== "idle" && `motion-tone-${motion.tone}`,
    motion && motion.heat > 0 && "has-heat",
    motion?.never && "is-never",
  ]
    .filter(Boolean)
    .join(" ")
  const style =
    motion && (motion.transform || motion.heat > 0)
      ? {
          ...(motion.transform ? { transform: motion.transform } : {}),
          ...(motion.heat > 0
            ? {
                "--rx-heat": Math.min(0.05 + 0.045 * motion.heat, 0.3).toFixed(
                  3,
                ),
              }
            : {}),
        }
      : undefined
  const meta = history
    ? "history"
    : data.initial
      ? "initial"
      : node.invokes[0]
        ? `invoke ${node.invokes[0].src}`
        : node.type
  const contents = (
    <>
      {data.region ? (
        <span className="rx-region-label" title={node.key}>
          ∥ {node.key.toUpperCase()}
        </span>
      ) : (
        <>
          <span className="rx-state-name" title={node.key}>
            {history ? "H" : node.key}
          </span>
          <span className="rx-state-meta" title={meta}>
            {meta}
          </span>
        </>
      )}
      {node.initial && <span className="rx-initial-dot" aria-hidden="true" />}
      {node.type === "final" && <span className="rx-end-tag">END</span>}
      {data.scoped?.map((handler) => {
        const hot = motion?.hot.includes(handler.edgeId) ?? false
        const unreached =
          handler.uncovered ||
          (motion?.unreached.includes(handler.edgeId) ?? false)

        return (
          <span
            key={handler.edgeId}
            className={[
              "rx-scoped-handler",
              handler.kind === "disruption" && "is-disruption",
              handler.kind === "detour" && "is-detour",
              handler.onPath && "is-path",
              hot && "is-hot",
              unreached && "is-unreached",
              handler.dim && !hot && "is-dim",
            ]
              .filter(Boolean)
              .join(" ")}
            title={`${handler.label} → ${handler.targets}`}
          >
            {handler.kind === "disruption" && (
              <Zap size={10} fill="currentColor" aria-hidden="true" />
            )}
            {handler.label} → {handler.targets}
          </span>
        )
      })}
      {(data.scopedOverflow ?? 0) > 0 && (
        <span className="rx-scoped-handler is-more">
          +{data.scopedOverflow} more · select a state for details
        </span>
      )}
      {motion && motion.heat > 1 && (
        <span className="rx-visit-count">×{motion.heat}</span>
      )}
      {motion?.never && (
        <span className="rx-never-caption">never on a route to an ending</span>
      )}
    </>
  )

  const handles = state.ports.map((port) => (
    <Handle
      key={port.id}
      id={port.id}
      type={port.type}
      position={
        {
          NORTH: Position.Top,
          EAST: Position.Right,
          SOUTH: Position.Bottom,
          WEST: Position.Left,
        }[port.side]
      }
      className="rx-canvas-port"
      style={{
        left: port.x,
        top: port.y,
        transform: "translate(-50%, -50%)",
      }}
    />
  ))

  if (compound)
    return (
      <div className={`${classes} rx-state-shell`} title={node.key}>
        {contents}
        {handles}
      </div>
    )

  return (
    <div className="rx-state-shell">
      <button
        type="button"
        className={classes}
        style={style}
        aria-pressed={data.selected}
        aria-label={`${node.key}, ${history ? "history" : node.type}`}
        title={node.key}
        onClick={() => data.onSelect(id)}
      >
        {contents}
      </button>
      {handles}
    </div>
  )
}

function RoutedEdge({
  id,
  data,
  markerEnd,
}: EdgeProps<FlowEdge>): ReactElement {
  if (!data?.route) return <></>
  const route = data.route

  const points = route.points
  const path = points
    .map((point, index) => `${index ? "L" : "M"}${point.x},${point.y}`)
    .join(" ")
  const label = eventLabel(route.transition, data.guards)

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        style={{
          stroke: data.unreached ? "var(--rx-unreached)" : data.color,
          strokeWidth: data.onPath ? 2.5 : 1.5,
          strokeDasharray:
            data.unreached || (data.kind === "detour" && !data.onPath)
              ? "5 4"
              : undefined,
          opacity: data.dim ? 0.3 : 1,
        }}
      />
      <EdgeLabelRenderer>
        <div
          className={[
            "rx-edge-label",
            data.onPath && "is-path",
            data.kind === "disruption" && "is-disruption",
            data.dim && !data.hot && "is-dim",
            data.hot && "is-hot",
            data.unreached && "is-unreached",
          ]
            .filter(Boolean)
            .join(" ")}
          style={{
            position: "absolute",
            left: (route.label?.x ?? 0) + (route.label?.width ?? 0) / 2,
            top: (route.label?.y ?? 0) + (route.label?.height ?? 0) / 2,
          }}
          aria-hidden="true"
        >
          {data.kind === "disruption" && <Zap size={10} fill="currentColor" />}
          {label}
        </div>
      </EdgeLabelRenderer>
    </>
  )
}

const nodeTypes: NodeTypes = { state: StateNode }
const edgeTypes: EdgeTypes = { route: RoutedEdge }

function nodeMotion(
  id: string,
  frame: MotionFrame,
  scene: MotionScene,
  explore: boolean,
  scoped: readonly ScopedHandler[] | undefined,
): NodeMotion {
  const resting = scene.resting.has(id)
  const visits = frame.visits.get(id) ?? 0
  const arrival = frame.arrivedBy.get(id)
  const active = id !== scene.rootId && frame.active.has(id)
  const transform = frame.transforms.get(id)
  const ids = scoped?.map((handler) => handler.edgeId) ?? []

  return {
    status: active ? "active" : visits > 0 && resting ? "visited" : "idle",
    tone: arrival?.final
      ? (scene.finalTones.get(id) ?? "success")
      : arrival?.disruption
        ? "disruption"
        : "path",
    heat: explore && resting ? visits : 0,
    never:
      explore &&
      frame.finished &&
      resting &&
      !scene.finals.has(id) &&
      visits === 0,
    transform: transform
      ? `translateX(${transform.dx.toFixed(2)}px) scale(${transform.scale.toFixed(3)})`
      : "",
    hot: ids.filter((edgeId) => frame.hotEdges.has(edgeId)),
    unreached:
      explore && frame.finished
        ? ids.filter((edgeId) => !frame.traversed.has(edgeId))
        : [],
  }
}

const motionKey = (motion: NodeMotion | undefined) =>
  motion
    ? [
        motion.status,
        motion.tone,
        motion.heat,
        motion.never,
        motion.transform,
        motion.hot.join(","),
        motion.unreached.join(","),
      ].join("|")
    : ""

function CanvasContents(props: ExplorerCanvasProps): ReactElement {
  const { machine, layout, scene, pathId, stateId, layers, focus, motion } =
    props
  const [hovered, setHovered] = useState<string | null>(null)
  const { fitView, zoomIn, zoomOut, setViewport } = useReactFlow()
  const viewport = useViewport()
  const clock = motion?.clock ?? idleClock
  const timeMs = useClockState(clock, (state) => state.timeMs)
  const playing = useClockState(clock, (state) => state.playing)
  const engaged = motion !== null && (playing || timeMs > 0)
  const explore = motion?.kind === "explore"
  const frame = useMemo(
    () =>
      motion && engaged
        ? frameAt(motion.timeline, timeMs, {
            parents: scene.parents,
            finalTones: scene.finalTones,
            keepTrail: motion.keepTrail,
            bursts: motion.kind === "explore",
            reduced: motion.reduced,
          })
        : null,
    [motion, engaged, timeMs, scene],
  )
  const selectedPath = machine.analysis.paths.find((path) => path.id === pathId)
  const pathNodes = useMemo(
    () => new Set(selectedPath?.nodeIds ?? []),
    [selectedPath],
  )
  const pathEdges = useMemo(
    () => new Set(selectedPath?.edgeIds ?? []),
    [selectedPath],
  )
  const byId = useMemo(
    () => new Map(machine.graph.nodes.map((node) => [node.id, node])),
    [machine.graph],
  )
  const select = useCallback(
    (id: string) => props.onSelectState(id),
    [props.onSelectState],
  )
  const detourOnlyNodes = useMemo(() => {
    const nodes = new Set<string>()

    for (const node of machine.graph.nodes) {
      const incident = machine.graph.edges.filter(
        (edge) => edge.source === node.id || edge.targets.includes(node.id),
      )

      if (
        incident.length > 0 &&
        incident.every(
          (edge) => machine.analysis.edgeKinds[edge.id] === "detour",
        )
      )
        nodes.add(node.id)
    }

    return nodes
  }, [machine.graph, machine.analysis.edgeKinds])

  // While a timeline plays, its trail carries the route; the selected path stops being emphasised.
  const baseNodes = useMemo<FlowNode[]>(() => {
    const realNodes: FlowNode[] = layout.nodes.map((state) => {
      const isPath = pathNodes.has(state.id)
      const selected = stateId === state.id
      const isHovered = hovered === state.id
      let parent = state.node.parent
      let parallelHidden = false

      while (parent) {
        const ancestor = byId.get(parent)

        if (!ancestor) break

        if (ancestor.type === "parallel") {
          parallelHidden = true
          break
        }

        parent = ancestor.parent
      }

      const layerHidden =
        (!layers.parallel &&
          (parallelHidden || state.node.type === "parallel")) ||
        (!layers.detours && detourOnlyNodes.has(state.id))

      const container =
        state.node.type === "compound" || state.node.type === "parallel"
      const scoped = scopedHandlers(state)

      return {
        id: state.id,
        type: "state",
        position: state.absolute,
        width: state.width,
        height: state.height,
        // Containers sit beneath routes; leaves sit above them (see edge zIndex).
        zIndex: container ? 0 : 2,
        data: {
          state,
          path: isPath && !engaged,
          dim: focus && !engaged && !isPath && !selected,
          selected,
          hovered: isHovered,
          hidden: layerHidden && !isPath && !selected,
          parallel: state.node.type === "parallel",
          initial: machine.analysis.initialStateIds.includes(state.id),
          region:
            state.node.parent !== undefined &&
            byId.get(state.node.parent)?.type === "parallel",
          ...(scoped.length
            ? {
                scoped: scoped
                  .slice(0, explorerScopeMetrics.maxRows)
                  .map((edge): ScopedHandler => {
                    const kind = machine.analysis.edgeKinds[edge.id] ?? "normal"
                    const onPath = pathEdges.has(edge.id) && !engaged
                    const layerOff =
                      (kind === "disruption" && !layers.disruptions) ||
                      (kind === "detour" && !layers.detours)

                    return {
                      edgeId: edge.id,
                      label: eventLabel(edge, layers.guards),
                      targets: edge.targets
                        .map((target) => byId.get(target)?.key ?? target)
                        .join(", "),
                      kind,
                      onPath,
                      dim: !onPath && ((focus && !engaged) || layerOff),
                      uncovered:
                        !engaged && (props.uncovered?.has(edge.id) ?? false),
                    }
                  }),
                scopedOverflow: Math.max(
                  0,
                  scoped.length - explorerScopeMetrics.maxRows,
                ),
              }
            : {}),
          onSelect: select,
        },
      }
    })

    return [
      {
        id: "__rx_start",
        type: "state",
        position: { x: scene.start.x - 6, y: scene.start.y - 12 },
        data: {
          start: true,
          path: false,
          dim: false,
          selected: false,
          hovered: false,
          hidden: false,
          parallel: false,
          initial: false,
          onSelect: select,
        },
        selectable: false,
        draggable: false,
        zIndex: 2,
      },
      ...realNodes,
    ]
  }, [
    layout,
    scene.start,
    engaged,
    pathNodes,
    pathEdges,
    layers.parallel,
    layers.detours,
    layers.disruptions,
    layers.guards,
    machine.analysis.edgeKinds,
    props.uncovered,
    byId,
    detourOnlyNodes,
    focus,
    stateId,
    hovered,
    machine.analysis.initialStateIds,
    select,
  ])

  // Reuse node objects whose data did not change so XYFlow re-renders only the states that moved.
  const nodeCache = useRef(
    new Map<string, { base: FlowNode; key: string; node: FlowNode }>(),
  )
  const nodes = useMemo(
    () =>
      baseNodes.map((base) => {
        const data = base.data
        const slice =
          frame && !data.start
            ? nodeMotion(base.id, frame, scene, explore, data.scoped)
            : undefined
        const key = motionKey(slice)
        const cached = nodeCache.current.get(base.id)

        if (cached && cached.base === base && cached.key === key)
          return cached.node
        const node: FlowNode = slice
          ? { ...base, data: { ...data, motion: slice } as CanvasNodeData }
          : base

        nodeCache.current.set(base.id, { base, key, node })

        return node
      }),
    [baseNodes, frame, scene, explore],
  )

  const baseEdges = useMemo<FlowEdge[]>(
    () =>
      layout.edges.map((route) => {
        const kind = machine.analysis.edgeKinds[route.transition.id] ?? "normal"
        const onPath = pathEdges.has(route.transition.id) && !engaged
        const color = onPath
          ? kind === "disruption"
            ? "var(--rx-disruption)"
            : "var(--rx-path)"
          : kind === "disruption"
            ? "var(--rx-disruption-muted)"
            : kind === "detour"
              ? "var(--rx-edge-detour)"
              : "var(--rx-edge-default)"
        const hidden =
          (kind === "disruption" && !layers.disruptions) ||
          (kind === "detour" && !layers.detours)

        return {
          id: route.id,
          type: "route",
          source: route.sourceId,
          target: route.targetId,
          sourceHandle: route.sourceHandle,
          targetHandle: route.targetHandle,
          markerEnd: { type: MarkerType.ArrowClosed, color },
          data: {
            route,
            kind,
            color,
            onPath,
            dim:
              (focus && !engaged && !pathEdges.has(route.transition.id)) ||
              (hidden && !onPath),
            guards: layers.guards,
          },
          selectable: false,
          zIndex: 1,
        }
      }),
    [layout, machine.analysis.edgeKinds, pathEdges, layers, focus, engaged],
  )
  const edgeCache = useRef(
    new Map<string, { base: FlowEdge; key: string; edge: FlowEdge }>(),
  )
  const edges = useMemo(
    () =>
      baseEdges.map((base) => {
        const transitionId = base.data!.route.transition.id
        const hot = frame?.hotEdges.has(transitionId) ?? false
        const unreached =
          (explore &&
            (frame?.finished ?? false) &&
            !(frame?.traversed.has(transitionId) ?? true)) ||
          (!engaged && (props.uncovered?.has(transitionId) ?? false))
        const key = `${hot}|${unreached}`
        const cached = edgeCache.current.get(base.id)

        if (cached && cached.base === base && cached.key === key)
          return cached.edge
        const edge: FlowEdge =
          hot || unreached
            ? {
                ...base,
                data: { ...base.data!, hot, unreached },
                ...(unreached
                  ? {
                      markerEnd: {
                        type: MarkerType.ArrowClosed,
                        color: "var(--rx-unreached)",
                      },
                    }
                  : {}),
              }
            : base

        edgeCache.current.set(base.id, { base, key, edge })

        return edge
      }),
    [baseEdges, frame, explore, engaged, props.uncovered],
  )

  useEffect(() => {
    void fitView({ padding: 0.16, duration: 0 })
  }, [layout, fitView])
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return

      if (stateId) props.onSelectState(null)
      else props.onFocusChange(false)
    }

    const element = document.querySelector<HTMLElement>(".rx-canvas-flow")

    element?.addEventListener("keydown", handleKeyDown)

    return () => element?.removeEventListener("keydown", handleKeyDown)
  }, [stateId, props.onSelectState, props.onFocusChange])

  const selected = stateId ? byId.get(stateId) : undefined
  const selectedPaths = selected
    ? machine.analysis.paths.filter((path) =>
        path.nodeIds.includes(selected.id),
      )
    : []
  const incoming = selected
    ? machine.graph.edges.filter((edge) => edge.targets.includes(selected.id))
    : []
  const outgoing = selected
    ? machine.graph.edges.filter((edge) => {
        let currentId: string | undefined = selected.id

        while (currentId) {
          const current = byId.get(currentId)

          if (!current) break

          if (edge.source === current.id) return true
          currentId = current.parent
        }

        return false
      })
    : []
  const selectedType = selected
    ? selected.parent && byId.get(selected.parent)?.type === "parallel"
      ? "parallel region"
      : selected.type === "parallel"
        ? "parallel"
        : selected.history !== undefined
          ? "history"
          : selected.type
    : ""
  const activeLeaves =
    frame && motion?.kind === "travel"
      ? machine.graph.nodes
          .filter(
            (node) => scene.resting.has(node.id) && frame.active.has(node.id),
          )
          .map((node) => node.id)
      : []

  const toggle = (key: keyof LayerState) =>
    props.onLayersChange({ ...layers, [key]: !layers[key] })

  return (
    <section className="rx-canvas" aria-label="Statechart canvas">
      <div
        className="rx-canvas-toolbar"
        role="toolbar"
        aria-label="Graph layers"
      >
        {(["guards", "disruptions", "detours", "parallel"] as const).map(
          (key) => (
            <button
              type="button"
              key={key}
              aria-pressed={layers[key]}
              onClick={() => toggle(key)}
            >
              <span className="rx-toggle-check" aria-hidden="true">
                {layers[key] ? "✓" : ""}
              </span>
              {key[0]!.toUpperCase() + key.slice(1)}
            </button>
          ),
        )}
        <span className="rx-toolbar-divider" />
        <button
          type="button"
          className="rx-focus-toggle"
          aria-pressed={focus}
          onClick={() => props.onFocusChange(!focus)}
        >
          <Scan size={14} />
          Focus path
        </button>
        <button
          type="button"
          className="rx-explore-toggle"
          aria-pressed={props.exploring}
          disabled={!props.exploring && machine.analysis.paths.length === 0}
          title={
            machine.analysis.paths.length === 0
              ? "No route reaches an ending, so there is nothing to explore"
              : "Try every representative route"
          }
          onClick={props.onExplore}
        >
          <Sparkles size={14} />
          Explore
        </button>
      </div>
      {frame && motion?.kind === "travel" && (
        <div className="rx-active-config">
          <span>Active configuration</span>
          <div>
            {activeLeaves.length ? (
              activeLeaves.map((id) => <code key={id}>{id}</code>)
            ) : (
              <code>—</code>
            )}
          </div>
        </div>
      )}
      <ReactFlow
        className="rx-canvas-flow"
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView={false}
        minZoom={0.1}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        onNodeMouseEnter={(_, node) => setHovered(node.id)}
        onNodeMouseLeave={() => setHovered(null)}
        proOptions={{ hideAttribution: true }}
      >
        {frame && motion && (
          <MotionLayer
            frame={frame}
            scene={scene}
            tokenStyle={explore ? "comet" : motion.tokenStyle}
          />
        )}
      </ReactFlow>
      <div className="rx-canvas-legend">
        <span>
          <i className="rx-legend-start" />
          Start
        </span>
        <span>
          <b>END</b>
          Ending
        </span>
        <span>
          <i className="rx-legend-path" />
          Selected path
        </span>
        <span>
          <Zap size={12} />
          Disruption
        </span>
        <span>
          <i className="rx-legend-detour" />
          Detour
        </span>
      </div>
      <div className="rx-canvas-zoom" role="group" aria-label="Zoom controls">
        <button
          type="button"
          aria-label="Zoom out"
          onClick={() => void zoomOut()}
        >
          −
        </button>
        <button
          type="button"
          aria-label="Reset zoom"
          onClick={() =>
            void setViewport({ ...viewport, zoom: 1 }, { duration: 160 })
          }
        >
          {Math.round(viewport.zoom * 100)}%
        </button>
        <button
          type="button"
          aria-label="Zoom in"
          onClick={() => void zoomIn()}
        >
          +
        </button>
        <button
          type="button"
          onClick={() => void fitView({ padding: 0.16, duration: 160 })}
        >
          Fit
        </button>
      </div>
      {selected && (
        <aside
          className="rx-selection-card"
          aria-label={`State ${selected.key}`}
        >
          <header>
            <div>
              <strong>{selected.key}</strong>
              <small>{selected.id}</small>
              <span className="rx-state-type">{selectedType}</span>
            </div>
            <button
              type="button"
              aria-label="Close state details"
              onClick={() => props.onSelectState(null)}
            >
              <X size={14} />
            </button>
          </header>
          <p className="rx-state-path">{statePath(selected.id, byId)}</p>
          <h3>Arrives from</h3>
          {incoming.length ? (
            incoming.map((edge) => (
              <div className="rx-transition-row" key={edge.id}>
                <span>{byId.get(edge.source)?.key ?? edge.source}</span>
                <small>
                  {transitionText(edge).event}{" "}
                  {edge.guard ? `[${guardLabel(edge.guard)}]` : ""}
                </small>
              </div>
            ))
          ) : (
            <p className="rx-empty-row">Entered at start</p>
          )}
          <h3>Can go to</h3>
          {outgoing.length ? (
            outgoing.map((edge) => (
              <TransitionRow
                key={edge.id}
                className={`rx-transition-row ${machine.analysis.edgeKinds[edge.id] === "disruption" ? "is-disruption" : ""}`}
                label={`Show ${transitionText(edge).event} in source`}
                onSelect={
                  props.onSelectTransition &&
                  (() => props.onSelectTransition?.(edge.id))
                }
              >
                <span>
                  {edge.targets
                    .map((target) => byId.get(target)?.key ?? target)
                    .join(", ") || "Targetless handler"}
                </span>
                <small>
                  {machine.analysis.edgeKinds[edge.id] === "disruption" && (
                    <Zap size={11} />
                  )}
                  {transitionText(edge).event}{" "}
                  {edge.guard ? `[${guardLabel(edge.guard)}]` : ""}
                </small>
              </TransitionRow>
            ))
          ) : (
            <p className="rx-empty-row">Final state — the machine stops here</p>
          )}
          <h3>On representative routes</h3>
          <div className="rx-path-chips">
            {selectedPaths.map((path) => (
              <button
                type="button"
                key={path.id}
                className={path.id === pathId ? "is-current" : ""}
                onClick={() => props.onSelectPath(path.id)}
              >
                {path.name}
              </button>
            ))}
          </div>
        </aside>
      )}
    </section>
  )
}

/** A transition in the selection card; a button when it can be shown in source. */
function TransitionRow(props: {
  readonly className: string
  readonly label: string
  readonly onSelect: (() => void) | undefined
  readonly children: ReactNode
}): ReactElement {
  return props.onSelect ? (
    <button
      type="button"
      className={`${props.className} is-selectable`}
      aria-label={props.label}
      onClick={props.onSelect}
    >
      {props.children}
    </button>
  ) : (
    <div className={props.className}>{props.children}</div>
  )
}

function statePath(
  id: string,
  nodes: ReadonlyMap<
    string,
    { readonly id: string; readonly key: string; readonly parent?: string }
  >,
): string {
  const labels: string[] = []
  let current = nodes.get(id)

  while (current) {
    labels.unshift(current.key)
    current = current.parent ? nodes.get(current.parent) : undefined
  }

  return labels.join(" / ")
}

export function ExplorerCanvas(props: ExplorerCanvasProps): ReactElement {
  return (
    <ReactFlowProvider>
      <CanvasContents {...props} />
    </ReactFlowProvider>
  )
}
