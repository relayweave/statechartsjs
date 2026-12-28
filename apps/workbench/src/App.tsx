import "./workbench.css"
import type { ResumeInvocation } from "@relayweave/statecharts"
import type {
  Actor,
  EventObject,
  GraphModel,
  InspectionEvent,
  Snapshot,
} from "@relayweave/statecharts"
import {
  parseVerificationReport,
  checkMachine,
  serviceCases,
  type VerificationReport,
} from "@relayweave/statecharts/verification"
import {
  assign,
  createActor,
  fromPromise,
  parseGraph,
  restoreActor,
  setup,
} from "@relayweave/statecharts"
import { fromMutation } from "@relayweave/statecharts-query"
import { QueryClient } from "@tanstack/query-core"
import {
  appendBounded,
  contextChanges,
  formatValue,
  isRecord,
  parseEventPayload,
  validateComposerEvent,
  type TimelineEntry,
} from "./app.js"
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import {
  ActorInspector,
  StatechartCanvas,
  createInspectionRecorder,
  describeDecision,
  useInspectionLog,
  type GraphSelection,
  type InspectionRecorder,
} from "@relayweave/statecharts-explorer/ui"
import {
  applicationMachine,
  decodeFormContext,
  localSave,
  type FormContext,
  type FormEvent,
  type FormInput,
  type SaveInput,
  type SaveOutput,
} from "./machines/application.machine.js"
import {
  decodeParallelContext,
  releaseMachine,
  type ParallelContext,
  type ParallelEvent,
} from "./machines/release.machine.js"

const queryClient = new QueryClient()
const querySaveActor = fromMutation<SaveOutput, Error, SaveInput>(queryClient, {
  mutation: { mutationFn: (input) => localSave(input) },
})

type AppSnapshot =
  | Snapshot<FormContext, unknown, unknown, FormEvent>
  | Snapshot<ParallelContext, unknown, unknown, ParallelEvent>
type MachineKind = "form" | "parallel"
type FormActor = Actor<FormContext, FormEvent, FormInput>
type ParallelActor = Actor<ParallelContext, ParallelEvent>
type ActorSession =
  | {
      readonly kind: "form"
      readonly actor: FormActor
      readonly owner: InspectionRecorder
    }
  | {
      readonly kind: "parallel"
      readonly actor: ParallelActor
      readonly owner: InspectionRecorder
    }
function makeFormMachine(mode: "LIVE" | "SANDBOX", queryBacked: boolean) {
  if (mode === "SANDBOX") {
    return applicationMachine.provide({
      actors: {
        saveDraft: fromPromise<SaveOutput, SaveInput>(({ input }) =>
          Promise.resolve().then(() => {
            if (input.email.toLowerCase().includes("fail"))
              throw new Error(
                "Simulated save rejected; edit the address and retry.",
              )

            return { receipt: `sim-${input.attempt}` }
          }),
        ),
      },
    })
  }

  return queryBacked
    ? applicationMachine.provide({ actors: { saveDraft: querySaveActor } })
    : applicationMachine
}

function makeFormActor(
  mode: "LIVE" | "SANDBOX",
  queryBacked: boolean,
  inspect: (event: InspectionEvent) => void,
  input: FormInput = {},
): FormActor {
  return createActor(makeFormMachine(mode, queryBacked), {
    input,
    effects: true,
    inspect,
  })
}

function stateLabel(snapshot: { value: unknown }): string {
  if (typeof snapshot.value === "string") return snapshot.value

  if (snapshot.value && typeof snapshot.value === "object")
    return Object.entries(snapshot.value)
      .map(([key, value]) => `${key}.${String(value)}`)
      .join(" · ")

  return String(snapshot.value)
}

function VerificationView({
  report,
  onClose,
}: {
  report: VerificationReport
  onClose: () => void
}) {
  const [frameIndex, setFrameIndex] = useState(0)
  const [selected, setSelected] = useState<GraphSelection | null>(null)
  const trace = report.counterexample?.frames ?? []
  const frame = trace[frameIndex]
  const transitionIds =
    frame?.inspections
      .filter((item) => item.type === "transition")
      .map((item) => item.transitionId)
      .filter((id): id is string => Boolean(id)) ?? []

  useEffect(() => {
    setFrameIndex(0)
    setSelected(null)
  }, [report])
  const context = frame?.snapshot.context
  const previous =
    frameIndex > 0 ? trace[frameIndex - 1]?.snapshot.context : undefined
  const changes =
    isRecord(context) && isRecord(previous)
      ? contextChanges(previous, context)
      : []
  const selectedEdge =
    selected?.type === "edge"
      ? report.graph.edges.find((edge) => edge.id === selected.id)
      : undefined

  return (
    <section
      className="verification-view panel"
      aria-label="Verification report"
    >
      <div className="panel-head">
        <div>
          <div className="panel-title">BOUNDED VERIFICATION · READ ONLY</div>
          <div className="panel-subtitle">
            {report.name} · {report.explored} explored · depth ≤{" "}
            {report.scope.depth}, executions ≤ {report.scope.executions}
          </div>
        </div>
        <button className="quiet-button" onClick={onClose}>
          Close verification view
        </button>
      </div>
      <div className="verification-summary" role="status">
        <strong className={`verification-status ${report.status}`}>
          {report.status.toUpperCase()}
        </strong>
        <span>
          {report.status === "bounded"
            ? "All supplied paths were explored only within the declared bounds; this is not a formal proof."
            : report.status === "incomplete"
              ? `Exploration incomplete: ${report.reason ?? "the configured scope was not fully explored."}`
              : `Counterexample found: ${report.counterexample?.rule ?? report.reason ?? "actor execution failed."}`}
        </span>
        <span>
          Checked: {report.checked.join(", ") || "No invariants listed"} ·
          Inputs: {report.scope.inputs} · Events:{" "}
          {report.scope.events.map((event) => event.type).join(", ") || "none"}{" "}
          · Services: {report.scope.services} · Timers:{" "}
          {report.scope.timers ? "on" : "off"} · Stop:{" "}
          {report.scope.stop ? "on" : "off"}
        </span>
        {report.reason && <span>Verifier detail: {report.reason}</span>}
        {report.counterexample && (
          <span>
            Input {report.counterexample.inputIndex + 1}:{" "}
            {formatValue(report.counterexample.input ?? null)}
          </span>
        )}
      </div>
      {!frame ? (
        <div className="verification-empty">
          This report has no counterexample trace to navigate. Its status
          describes bounded exploration, not unbounded correctness.
        </div>
      ) : (
        <>
          <div
            className="verification-frame-nav"
            aria-label="Counterexample frames"
          >
            <span>Shortest counterexample · {report.counterexample?.rule}</span>
            <div>
              <button
                className="secondary-button"
                aria-label="Previous frame"
                disabled={frameIndex === 0}
                onClick={() => setFrameIndex((index) => Math.max(0, index - 1))}
              >
                ←
              </button>
              <span data-testid="verification-frame-position">
                Frame {frameIndex + 1} / {trace.length} · operation{" "}
                {frame.index}
              </span>
              <button
                className="secondary-button"
                aria-label="Next frame"
                disabled={frameIndex >= trace.length - 1}
                onClick={() =>
                  setFrameIndex((index) =>
                    Math.min(trace.length - 1, index + 1),
                  )
                }
              >
                →
              </button>
            </div>
          </div>
          <div className="verification-grid">
            <div className="verification-graph">
              <div className="panel-subtitle">
                Artifact graph · active states and observed transitions
                highlighted
              </div>
              <StatechartCanvas
                graph={report.graph}
                active={frame?.snapshot.active ?? []}
                selected={selected}
                onSelect={setSelected}
                highlightedTransitions={transitionIds}
                ariaLabel="Verification artifact graph"
                modeLabel="Verification · read only"
              />
              {selectedEdge && (
                <div className="verification-evidence">
                  Selected transition: {selectedEdge.id} · {selectedEdge.event}{" "}
                  · guard {selectedEdge.guard ?? "none"} · targets{" "}
                  {selectedEdge.targets.join(", ") || "none"}
                </div>
              )}
            </div>
            <div className="verification-frame-details">
              <strong>
                Frame {frameIndex + 1} ·{" "}
                {frame.step
                  ? frame.step.type === "event"
                    ? `event ${frame.step.event.type}`
                    : frame.step.type
                  : "initial snapshot"}
              </strong>
              <dl>
                <dt>State</dt>
                <dd>{stateLabel(frame.snapshot)}</dd>
                <dt>Status</dt>
                <dd>{frame.snapshot.status}</dd>
                <dt>Virtual time</dt>
                <dd>{frame.time}</dd>
                <dt>Context changes</dt>
                <dd>
                  {changes.join("; ") ||
                    "No context changes from prior publication"}
                </dd>
              </dl>
              <pre className="context-json">
                {JSON.stringify(frame.snapshot.context, null, 2)}
              </pre>
              {frame.snapshot.error !== undefined && (
                <div className="inline-error">
                  Actor error: {formatValue(frame.snapshot.error)}
                </div>
              )}
              <h3>Actual runtime evidence</h3>
              {frame.inspections.length === 0 ? (
                <p>No transition or guard inspection in this frame.</p>
              ) : (
                frame.inspections.map((item, index) => (
                  <div
                    className="inspection-item"
                    key={`${item.transitionId ?? item.nodeId ?? item.type}-${index}`}
                  >
                    <div>
                      <strong>{item.type}</strong>
                      <span>
                        {item.event === undefined
                          ? ""
                          : formatValue(item.event)}
                      </span>
                    </div>
                    <small>
                      {item.transitionId ??
                        item.nodeId ??
                        item.invocationId ??
                        "runtime"}
                    </small>
                    {typeof item.result === "boolean" && (
                      <b
                        className={item.result ? "guard-pass" : "guard-reject"}
                      >
                        {item.result ? "GUARD PASS" : "GUARD REJECTED"}
                      </b>
                    )}
                  </div>
                ))
              )}
              <h3>Services / resources</h3>
              {frame.services.length === 0 ? (
                <p>No services in this frame.</p>
              ) : (
                frame.services.map((service) => (
                  <div className="inspection-item" key={service.id}>
                    <strong>{service.invocationId}</strong>
                    <small>
                      {service.kind} ·{" "}
                      {service.aborted
                        ? "aborted"
                        : service.settled
                          ? "settled"
                          : "pending"}{" "}
                      · disposals {service.disposals}
                    </small>
                    {service.input !== undefined && (
                      <code>Input: {formatValue(service.input)}</code>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </>
      )}
    </section>
  )
}

const verificationSave = fromPromise<SaveOutput, SaveInput>(
  async ({ input }) => ({
    receipt: `controlled-${input.attempt}`,
  }),
)

function makeVerificationMachine(brokenValidation: boolean) {
  return setup<{
    context: FormContext
    events: FormEvent
    input: FormInput
  }>()({
    actors: { verificationSave },
  })
    .extend({
      guards: {
        completeForm: ({ context }) =>
          brokenValidation ||
          (context.name.trim().length > 0 && context.email.includes("@")),
      },
      actions: {
        beginSave: assign(({ context }) => ({
          ...context,
          attempts: context.attempts + 1,
        })),
      },
    })
    .createMachine({
      id: "verification-review-save",
      initial: "editing",
      context: ({ input }) => ({
        name: input?.name ?? "Jordan Lee",
        email: input?.email ?? "",
        attempts: 0,
        message: "",
        saved: false,
      }),
      states: {
        editing: {
          on: { SUBMIT: [{ guard: "completeForm", target: "review" }] },
        },
        review: { on: { SUBMIT: { target: "saving", actions: "beginSave" } } },
        saving: {
          invoke: {
            id: "saveDraft",
            src: "verificationSave",
            input: ({ context }) => ({
              name: context.name,
              email: context.email,
              attempt: context.attempts,
            }),
            onDone: "complete",
          },
        },
        complete: { type: "final" },
      },
    })
}

async function runVerificationDemo(brokenValidation: boolean) {
  return checkMachine(makeVerificationMachine(brokenValidation), {
    name: brokenValidation
      ? "Review/save · broken email guard"
      : "Review/save · fixed email guard",
    events: [{ type: "SUBMIT" }],
    inputs: [{ name: "Jordan Lee", email: "" }],
    services: [
      serviceCases(verificationSave, {
        resolve: [{ receipt: "controlled-demo" }],
      }),
    ],
    invariants: {
      "Saving requires a valid email": (snapshot) =>
        (snapshot.value !== "saving" && snapshot.value !== "complete") ||
        snapshot.context.email.includes("@"),
    },
    bounds: { depth: 3, executions: 80 },
  })
}

function parseVerificationReports(text: string): readonly VerificationReport[] {
  if (text.length > 4 * 1024 * 1024)
    throw new Error("Verification report exceeds 4 MiB.")
  let value: unknown

  try {
    value = JSON.parse(text) as unknown
  } catch {
    return [parseVerificationReport(text)]
  }

  if (isRecord(value) && "reports" in value) {
    if (value.version !== 1)
      throw new Error("Verification envelope requires version 1.")

    if (
      Object.keys(value).some((key) => key !== "version" && key !== "reports")
    )
      throw new Error("Verification envelope contains unsupported fields.")

    if (!Array.isArray(value.reports) || value.reports.length === 0)
      throw new Error("Verification report envelope contains no reports.")

    return value.reports.map((report) => parseVerificationReport(report))
  }

  return [parseVerificationReport(value)]
}

function VerificationImportPanel({
  onReport,
}: {
  onReport: (report: VerificationReport) => void
}) {
  const [text, setText] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [reports, setReports] = useState<readonly VerificationReport[]>([])
  const [selectedReport, setSelectedReport] = useState(0)
  const importReport = () => {
    try {
      const parsed = parseVerificationReports(text)

      setReports(parsed)
      setSelectedReport(0)
      onReport(parsed[0]!)
      setError("")
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Invalid verification report.",
      )
    }
  }

  const upload = async (file: File | undefined) => {
    if (!file) return

    try {
      if (file.size > 4 * 1024 * 1024)
        throw new Error("Verification report exceeds 4 MiB.")
      const contents = await file.text()

      setText(contents)
      const parsed = parseVerificationReports(contents)

      setReports(parsed)
      setSelectedReport(0)
      onReport(parsed[0]!)
      setError("")
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Invalid verification report.",
      )
    }
  }

  const demo = async (broken: boolean) => {
    setBusy(true)
    setError("")

    try {
      const report = await runVerificationDemo(broken)

      setReports([report])
      setSelectedReport(0)
      onReport(report)
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Bounded verification could not run.",
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      className="verification-import panel"
      aria-label="Verification report import"
    >
      <div className="panel-head">
        <div>
          <div className="panel-title">VERIFICATION · BOUNDED EXPLORATION</div>
          <div className="panel-subtitle">
            Read-only report viewer · not a formal proof
          </div>
        </div>
      </div>
      <p>
        Import inert JSON from <code>statecharts check --json</code>. Reports
        are parsed as data; no machine code, events, services, or actions are
        executed.
      </p>
      <textarea
        aria-label="Verification report JSON"
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="Paste VerificationReport or { version: 1, reports: [...] }"
      />
      <div className="verification-actions">
        <button className="secondary-button" onClick={importReport}>
          Validate &amp; view report
        </button>
        <label className="secondary-button verification-upload">
          Upload report
          <input
            aria-label="Upload verification report"
            type="file"
            accept="application/json,.json"
            onChange={(event) => void upload(event.target.files?.[0])}
          />
        </label>
        <button
          className="secondary-button"
          disabled={busy}
          onClick={() => void demo(true)}
        >
          Run broken-rule demo
        </button>
        <button
          className="secondary-button"
          disabled={busy}
          onClick={() => void demo(false)}
        >
          Run fixed-rule demo
        </button>
        {reports.length > 1 && (
          <label className="verification-report-select">
            Report
            <select
              aria-label="Select verification report"
              value={selectedReport}
              onChange={(event) => {
                const index = Number(event.target.value)

                setSelectedReport(index)
                onReport(reports[index]!)
              }}
            >
              {reports.map((report, index) => (
                <option key={`${report.name}-${index}`} value={index}>
                  {report.name} · {report.status}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {error && (
        <div role="alert" className="inline-error">
          {error}
        </div>
      )}
    </section>
  )
}

function contextRecord(
  context: FormContext | ParallelContext,
): Readonly<Record<string, unknown>> {
  return Object.fromEntries(Object.entries(context))
}

export default function App() {
  const [mode, setMode] = useState<"LIVE" | "SANDBOX">("LIVE")
  const [queryBacked, setQueryBacked] = useState(false)
  const [showVerification, setShowVerification] = useState(false)
  const [verificationReport, setVerificationReport] =
    useState<VerificationReport | null>(null)
  const lastObservedEvent = useRef("Actor started")
  const activeRecorder = useRef<InspectionRecorder | null>(null)
  const inspect = useCallback(
    (owner: InspectionRecorder, event: InspectionEvent) => {
      if (activeRecorder.current !== owner) return

      if (
        (event.type === "transition" ||
          event.type === "guard" ||
          event.type === "forbidden" ||
          (event.type === "event" &&
            isRecord(event.detail) &&
            event.detail.accepted === true)) &&
        event.event
      ) {
        lastObservedEvent.current = event.event.type
      }

      owner.inspect(event)
    },
    [],
  )
  const recorderFor = useCallback(
    (owner: InspectionRecorder) => (event: InspectionEvent) =>
      inspect(owner, event),
    [inspect],
  )
  const [session, setSession] = useState<ActorSession>(() => {
    const owner = createInspectionRecorder({ limit: 80 })

    return {
      kind: "form",
      owner,
      actor: makeFormActor("LIVE", false, recorderFor(owner)),
    }
  })
  const { kind, actor, owner: sessionOwner } = session
  const inspections = useInspectionLog(sessionOwner).records

  if (activeRecorder.current === null) activeRecorder.current = sessionOwner
  const actorLifecycle = useRef(new Map<ActorSession["actor"], object>())
  const subscribeSnapshot = useCallback(
    (notify: () => void) => {
      const subscription = actor.subscribe(notify)

      return () => subscription.unsubscribe()
    },
    [actor],
  )
  const getSnapshot = useCallback(() => actor.getSnapshot(), [actor])
  const snapshot = useSyncExternalStore(
    subscribeSnapshot,
    getSnapshot,
    getSnapshot,
  )
  const previousSnapshot = useRef(snapshot)
  const [timeline, setTimeline] = useState<readonly TimelineEntry[]>([])
  const [selectedTimeline, setSelectedTimeline] =
    useState<TimelineEntry | null>(null)
  const [eventType, setEventType] = useState("FIELD_CHANGED")
  const [payload, setPayload] = useState(
    '{"field":"name","value":"Jordan Lee"}',
  )
  const [eventError, setEventError] = useState("")
  const [selected, setSelected] = useState<GraphSelection | null>(null)
  const [importError, setImportError] = useState("")
  const [graphText, setGraphText] = useState("")
  const [showImport, setShowImport] = useState(false)
  const [showCheckpoint, setShowCheckpoint] = useState(false)
  const [checkpointText, setCheckpointText] = useState("")
  const [checkpointError, setCheckpointError] = useState("")
  const [approveRestarts, setApproveRestarts] = useState(false)
  const [importedGraph, setImportedGraph] = useState<GraphModel | null>(null)
  const machineGraph = useMemo(
    () =>
      kind === "form"
        ? applicationMachine.getGraph()
        : releaseMachine.getGraph(),
    [kind],
  )
  const graph = importedGraph ?? machineGraph
  const historic = selectedTimeline !== null
  const activeIds = importedGraph
    ? []
    : (selectedTimeline?.active ?? snapshot.active)
  const presentationStatus = selectedTimeline?.status ?? snapshot.status

  useEffect(() => {
    activeRecorder.current = sessionOwner

    return () => {
      if (activeRecorder.current === sessionOwner) activeRecorder.current = null
    }
  }, [sessionOwner])

  useEffect(() => {
    previousSnapshot.current = actor.getSnapshot()
    const subscription = actor.subscribe((next: AppSnapshot) => {
      if (activeRecorder.current !== sessionOwner) return

      const current = next
      const previous = previousSnapshot.current

      previousSnapshot.current = current
      setTimeline((items) =>
        activeRecorder.current === sessionOwner
          ? appendBounded(items, {
              id: (items.at(-1)?.id ?? 0) + 1,
              title: stateLabel(current),
              event: lastObservedEvent.current,
              state: stateLabel(current),
              active: current.active,
              status: current.status,
              context: contextRecord(current.context),
              changed: contextChanges(
                contextRecord(previous.context),
                contextRecord(current.context),
              ),
              at: new Date().toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              }),
            })
          : items,
      )
    })

    return () => subscription.unsubscribe()
  }, [actor, sessionOwner])
  useEffect(() => {
    const token = {}

    actorLifecycle.current.set(actor, token)
    actor.start()

    return () => {
      queueMicrotask(() => {
        if (actorLifecycle.current.get(actor) === token) {
          actorLifecycle.current.delete(actor)
          actor.stop()
        }
      })
    }
  }, [actor])

  const chooseMachine = useCallback(
    (
      next: MachineKind,
      nextMode: "LIVE" | "SANDBOX" = "LIVE",
      nextQueryBacked = queryBacked,
    ) => {
      const nextOwner = createInspectionRecorder({ limit: 80 })
      const nextInspect = recorderFor(nextOwner)

      activeRecorder.current = nextOwner
      const priorForm =
        session.kind === "form"
          ? session.actor.getSnapshot().context
          : undefined
      const nextInput = priorForm
        ? { name: priorForm.name, email: priorForm.email }
        : {}
      const nextSession: ActorSession =
        next === "form"
          ? {
              kind: "form",
              owner: nextOwner,
              actor: makeFormActor(
                nextMode,
                nextQueryBacked,
                nextInspect,
                nextInput,
              ),
            }
          : {
              kind: "parallel",
              owner: nextOwner,
              actor: createActor(releaseMachine, {
                effects: true,
                inspect: nextInspect,
              }),
            }

      setMode(nextMode)
      setQueryBacked(nextQueryBacked)
      setEventType(next === "form" ? "FIELD_CHANGED" : "RUN_CHECKS")
      setPayload(
        next === "form" ? '{"field":"name","value":"Jordan Lee"}' : "{}",
      )
      setEventError("")
      setImportError("")
      setTimeline([])
      lastObservedEvent.current = "Actor started"
      setSelectedTimeline(null)
      setSelected(null)
      setImportedGraph(null)
      setSession(nextSession)
    },
    [recorderFor, queryBacked, session],
  )
  const context = historic ? selectedTimeline?.context : snapshot.context
  const currentState = importedGraph
    ? "Structural graph · read-only"
    : (selectedTimeline?.state ?? stateLabel(snapshot))
  const sendEvent = (event: FormEvent | ParallelEvent) => {
    if (historic || importedGraph) return

    if (event.type === "RESET" && snapshot.status !== "active") {
      chooseMachine(kind, mode, queryBacked)

      return
    }

    if (session.kind === "form") {
      if (event.type === "RUN_CHECKS") {
        setEventError("That event is not supported by the form example.")

        return
      }

      session.actor.send(event)
    } else {
      if (event.type !== "RUN_CHECKS" && event.type !== "RESET") {
        setEventError("That event is not supported by the release example.")

        return
      }

      session.actor.send(event)
    }

    setEventError("")
  }

  const composerSend = () => {
    if (historic || importedGraph) return
    const parsed = parseEventPayload(payload)

    if ("error" in parsed) {
      setEventError(parsed.error)

      return
    }

    const validated = validateComposerEvent(kind, eventType, parsed.value)

    if ("error" in validated) {
      setEventError(validated.error)

      return
    }

    sendEvent(validated.event)
  }

  const exportGraph = () => {
    const text = JSON.stringify(graph, null, 2)

    setGraphText(text)
    setShowImport(true)
    setImportError("Graph JSON exported. Copy the text to save it.")
  }

  const exportCheckpoint = () => {
    if (mode !== "LIVE" || historic || importedGraph) {
      setCheckpointError(
        "Checkpoint export is limited to the current LIVE actor.",
      )

      return
    }

    try {
      setCheckpointText(JSON.stringify(actor.getPersistedSnapshot(), null, 2))
      setApproveRestarts(false)
      setCheckpointError("")
    } catch (error) {
      setCheckpointError(
        error instanceof Error ? error.message : "Checkpoint export failed.",
      )
    }
  }

  const restoreCheckpoint = () => {
    if (mode !== "LIVE") {
      setCheckpointError("Execution restore is available only for LIVE actors.")

      return
    }

    if (historic || importedGraph) {
      setCheckpointError("Return to the live actor graph before restoring.")

      return
    }

    const parsed = parseEventPayload(checkpointText)

    if ("error" in parsed) {
      setCheckpointError(`Invalid checkpoint JSON: ${parsed.error}`)

      return
    }

    if (!isRecord(parsed.value) || !Array.isArray(parsed.value.invocations)) {
      setCheckpointError(
        "Invalid checkpoint: expected a persisted actor snapshot.",
      )

      return
    }

    const pending = parsed.value.invocations.filter(
      (invocation): invocation is Record<string, unknown> =>
        isRecord(invocation) &&
        (invocation.logicType === "promise" ||
          invocation.logicType === "callback"),
    )

    if (pending.length > 0 && !approveRestarts) {
      setCheckpointError(
        `${pending.length} pending resource(s) require explicit restart approval. Restart may repeat external side effects.`,
      )

      return
    }

    try {
      const owner = createInspectionRecorder({ limit: 80 })
      const nextInspect = recorderFor(owner)
      const restartInvocations = (_invocation: ResumeInvocation) =>
        pending.length > 0 && approveRestarts
      const restored =
        kind === "form"
          ? restoreActor(makeFormMachine(mode, queryBacked), {
              snapshot: parsed.value,
              restore: { context: decodeFormContext, restartInvocations },
              effects: true,
              inspect: nextInspect,
            })
          : restoreActor(releaseMachine, {
              snapshot: parsed.value,
              restore: { context: decodeParallelContext, restartInvocations },
              effects: true,
              inspect: nextInspect,
            })

      activeRecorder.current = owner
      lastObservedEvent.current = "Execution restored"
      setApproveRestarts(false)
      setSelectedTimeline(null)
      setImportedGraph(null)
      setTimeline([])
      setCheckpointError(
        `Checkpoint restored into a fresh ${mode.toLowerCase()} actor; history remains separate.`,
      )
      setSession(
        kind === "form"
          ? { kind: "form", actor: restored as FormActor, owner }
          : { kind: "parallel", actor: restored as ParallelActor, owner },
      )
    } catch (error) {
      setCheckpointError(
        error instanceof Error ? error.message : "Checkpoint restore failed.",
      )
    }
  }

  const importGraph = () => {
    const parsed = parseEventPayload(graphText)

    if ("error" in parsed) {
      setImportedGraph(null)
      setImportError(`Invalid JSON: ${parsed.error}`)

      return
    }

    try {
      const validated = parseGraph(parsed.value)

      setImportedGraph(validated)
      setImportError(
        "Graph structure imported in read-only metadata view. Executable closures are never restored.",
      )
    } catch (error) {
      setImportedGraph(null)
      setImportError(
        error instanceof Error ? error.message : "Graph is invalid.",
      )
    }
  }

  const selectedNode =
    selected?.type === "node"
      ? graph.nodes.find((node) => node.id === selected.id)
      : undefined
  const selectedEdge =
    selected?.type === "edge"
      ? graph.edges.find((edge) => edge.id === selected.id)
      : undefined
  const formContext = snapshot.context as FormContext
  const eventExamples: Readonly<Record<string, string>> =
    kind === "form"
      ? {
          FIELD_CHANGED: '{"field":"name","value":"Jordan Lee"}',
          SUBMIT: "{}",
          EDIT: "{}",
          RETRY: "{}",
          OPEN_NOTES: "{}",
          RETURN_TO_SUMMARY: "{}",
          RETURN_TO_REVIEW: "{}",
          RESET: "{}",
        }
      : { RUN_CHECKS: "{}", RESET: "{}" }
  const eventExample = (name: string) => eventExamples[name] ?? "{}"
  const changeEvent = (value: string) => {
    setEventType(value)
    setPayload(eventExample(value))
  }

  return (
    <div className="workbench-shell">
      <header className="topbar">
        <a className="brand" href="#/" aria-label="Back to statechart explorer">
          <span className="brand-mark">R</span>
          <span>
            relayweave <i>/</i> workbench
          </span>
        </a>
        <div className="header-right">
          <span className="local-pill">
            <span /> LIVE SESSION
          </span>
          <a className="quiet-button" href="#/">
            Explorer
          </a>
          <button
            className="icon-button"
            aria-label="Export graph"
            onClick={exportGraph}
          >
            ⇧
          </button>
          <button
            className="quiet-button"
            onClick={() => setShowImport((value) => !value)}
          >
            Graph JSON
          </button>
          <button
            className="quiet-button"
            aria-label="Execution checkpoint"
            title="Execution checkpoint"
            onClick={() => setShowCheckpoint((value) => !value)}
          >
            Checkpoint
          </button>
          <button
            className="quiet-button"
            onClick={() => setShowVerification((value) => !value)}
            aria-expanded={showVerification}
          >
            Verification
          </button>
        </div>
      </header>
      <main id="top">
        <section className="page-heading">
          <div>
            <div className="eyebrow">
              STATECHART EXPLORER <span>·</span> 01
            </div>
            <h1>
              See the system <em>in motion.</em>
            </h1>
            <p>
              Inspect compiled statecharts, follow real transitions, and
              experiment safely.
            </p>
          </div>
          <div className="heading-controls">
            <label className="example-select">
              EXAMPLE
              <select
                aria-label="Statechart example"
                value={kind}
                onChange={(event) => {
                  if (
                    event.target.value === "form" ||
                    event.target.value === "parallel"
                  )
                    chooseMachine(event.target.value)
                }}
              >
                <option value="form">Form · review / save</option>
                <option value="parallel">Release · parallel checks</option>
              </select>
            </label>
            <div
              className="mode-switch"
              role="tablist"
              aria-label="Execution mode"
            >
              <button
                className={mode === "LIVE" ? "active" : ""}
                onClick={() => {
                  if (mode !== "LIVE") chooseMachine(kind, "LIVE")
                }}
              >
                ● Live
              </button>
              <button
                className={mode === "SANDBOX" ? "active sandbox" : ""}
                onClick={() => {
                  if (mode !== "SANDBOX") chooseMachine(kind, "SANDBOX")
                }}
              >
                ◇ Sandbox
              </button>
            </div>
          </div>
        </section>
        {showVerification && (
          <div className="verification-area">
            <VerificationImportPanel onReport={setVerificationReport} />
            {verificationReport && (
              <VerificationView
                key={`${verificationReport.name}-${verificationReport.explored}`}
                report={verificationReport}
                onClose={() => {
                  setVerificationReport(null)
                  setShowVerification(false)
                }}
              />
            )}
          </div>
        )}
        {showImport && (
          <section className="import-panel">
            <div>
              <strong>Structural graph exchange</strong>
              <span>Metadata only · no code or closures are evaluated</span>
            </div>
            <textarea
              aria-label="Graph JSON"
              value={graphText}
              onChange={(event) => setGraphText(event.target.value)}
              placeholder="Paste a versioned graph JSON…"
            />
            <div className="import-actions">
              <button className="secondary-button" onClick={importGraph}>
                Validate &amp; import
              </button>
              {importedGraph && (
                <button
                  className="text-button"
                  onClick={() => setImportedGraph(null)}
                >
                  Return to actor graph
                </button>
              )}
              <span role="status">{importError}</span>
            </div>
          </section>
        )}
        {showCheckpoint && (
          <section className="import-panel checkpoint-panel">
            <div>
              <strong>Execution checkpoint · {kind} v1.0.0</strong>
              <span>
                Separate from graph JSON and historical snapshots. Restore only
                into the selected built-in machine.
              </span>
            </div>
            <div className="import-actions">
              <button
                className="secondary-button"
                onClick={exportCheckpoint}
                disabled={mode !== "LIVE" || historic || importedGraph !== null}
              >
                Export current execution
              </button>
              <span>
                Checkpointing is LIVE-only; sandbox, graph imports, and history
                remain isolated.
              </span>
            </div>
            <textarea
              aria-label="Execution checkpoint JSON"
              value={checkpointText}
              onChange={(event) => {
                setCheckpointText(event.target.value)
                setApproveRestarts(false)
                setCheckpointError("")
              }}
              placeholder="Paste a versioned execution checkpoint…"
            />
            <label className="checkpoint-warning">
              <input
                type="checkbox"
                checked={approveRestarts}
                onChange={(event) => setApproveRestarts(event.target.checked)}
              />
              I approve restarting pending promise/callback work. External
              side-effects may repeat; reconcile operations first.
            </label>
            <div className="import-actions">
              <button
                className="secondary-button"
                onClick={restoreCheckpoint}
                disabled={mode !== "LIVE" || historic || importedGraph !== null}
              >
                Validate &amp; restore execution
              </button>
              <span role="status">{checkpointError}</span>
            </div>
          </section>
        )}
        <section className="workspace-grid">
          <div className="graph-panel panel">
            <div className="panel-head graph-head">
              <div>
                <div className="panel-title">
                  <span className="pulse" /> COMPILED GRAPH
                </div>
                <div className="panel-subtitle">
                  {kind === "form"
                    ? "Application · form / review / save"
                    : "Release · concurrent quality and approval"}
                </div>
              </div>
              <span className="graph-reading-hint">
                States, scoped handlers &amp; transitions
              </span>
            </div>
            {importedGraph || historic ? (
              <StatechartCanvas
                graph={graph}
                active={activeIds}
                selected={selected}
                onSelect={setSelected}
                modeLabel={
                  importedGraph ? "Imported · read only" : "History · read only"
                }
              />
            ) : (
              <ActorInspector<EventObject>
                actor={actor}
                graph={graph}
                recorder={sessionOwner}
                selection={{ selected, onSelect: setSelected }}
                records="all"
                recent={24}
                modeLabel={
                  mode === "SANDBOX"
                    ? "Sandbox · no writes"
                    : "Live · read only"
                }
              />
            )}
            <div className="graph-footer">
              <span>
                <b>{graph.nodes.length - 1}</b> states <span>·</span>{" "}
                <b>{graph.edges.length}</b> transitions
              </span>
              <span>
                Compiled model <b>v{graph.version}</b>
              </span>
            </div>
          </div>
          <aside className="inspector-column">
            <section className="panel live-card">
              <div className="panel-head">
                <div>
                  <div className="panel-title">
                    {importedGraph
                      ? "IMPORTED GRAPH"
                      : historic
                        ? "HISTORY VIEW"
                        : mode === "SANDBOX"
                          ? "SANDBOX ACTOR"
                          : "LIVE ACTOR"}
                  </div>
                  <div className="panel-subtitle">
                    {importedGraph
                      ? "Structural metadata · read-only"
                      : historic
                        ? "Read-only snapshot · no writes"
                        : mode === "SANDBOX"
                          ? "Deterministic simulation service · no writes"
                          : kind === "form" && queryBacked
                            ? "QueryClient-backed local mutation"
                            : "Provider-free local actor"}
                  </div>
                </div>
                <span
                  className={`status-chip ${historic ? "history-chip" : presentationStatus === "active" ? "running" : "stopped"}`}
                >
                  {importedGraph
                    ? "METADATA"
                    : presentationStatus.toUpperCase()}
                </span>
              </div>
              <div className="state-readout">
                <span>ACTIVE CONFIGURATION</span>
                <strong>{currentState}</strong>
                <div>
                  {historic
                    ? "Selected timeline snapshot"
                    : activeIds.map((id) => (
                        <span className="active-id" key={id}>
                          {id}
                        </span>
                      ))}
                </div>
              </div>
              {kind === "form" &&
                mode === "LIVE" &&
                !historic &&
                !importedGraph && (
                  <div className="service-switch">
                    <span>Local save · browser only</span>
                    <button
                      onClick={() => chooseMachine(kind, "LIVE", !queryBacked)}
                    >
                      {queryBacked
                        ? "TanStack Query · enabled"
                        : "Provider-free local"}
                    </button>
                  </div>
                )}
              <div className="context-head">
                <span>CONTEXT</span>
                <button onClick={() => setSelected(null)}>JSON</button>
              </div>
              <pre className="context-json">
                {JSON.stringify(context, null, 2)}
              </pre>
              {kind === "form" && !historic && !importedGraph && (
                <div className="form-preview">
                  <span>FORM PREVIEW</span>
                  <label>
                    Name
                    <input
                      value={formContext.name}
                      disabled={snapshot.value !== "editing"}
                      onChange={(event) =>
                        sendEvent({
                          type: "FIELD_CHANGED",
                          field: "name",
                          value: event.target.value,
                        })
                      }
                    />
                  </label>
                  <label>
                    Email
                    <input
                      value={formContext.email}
                      disabled={snapshot.value !== "editing"}
                      onChange={(event) =>
                        sendEvent({
                          type: "FIELD_CHANGED",
                          field: "email",
                          value: event.target.value,
                        })
                      }
                    />
                  </label>
                  {formContext.message && (
                    <div
                      className={
                        formContext.saved ? "inline-success" : "inline-error"
                      }
                    >
                      {formContext.message}
                    </div>
                  )}
                </div>
              )}
              {kind === "form" && (
                <div className="quick-actions">
                  <button
                    className="secondary-button"
                    onClick={() => sendEvent({ type: "SUBMIT" })}
                    disabled={
                      historic ||
                      importedGraph !== null ||
                      snapshot.status !== "active"
                    }
                  >
                    Submit / continue
                  </button>
                  <button
                    className="secondary-button"
                    onClick={() => sendEvent({ type: "EDIT" })}
                    disabled={historic || importedGraph !== null}
                  >
                    Edit
                  </button>
                  <button
                    className="secondary-button"
                    onClick={() => sendEvent({ type: "RETRY" })}
                    disabled={historic || importedGraph !== null}
                  >
                    Retry
                  </button>
                  <button
                    className="text-button"
                    onClick={() => sendEvent({ type: "RESET" })}
                    disabled={historic || importedGraph !== null}
                  >
                    Reset
                  </button>
                </div>
              )}
              {kind === "parallel" && (
                <div className="quick-actions">
                  <button
                    className="primary-button"
                    onClick={() => sendEvent({ type: "RUN_CHECKS" })}
                    disabled={historic || importedGraph !== null}
                  >
                    Run parallel checks
                  </button>
                  <button
                    className="text-button"
                    onClick={() => sendEvent({ type: "RESET" })}
                    disabled={historic || importedGraph !== null}
                  >
                    Reset
                  </button>
                </div>
              )}
            </section>
            <section className="panel details-card">
              <div className="panel-head">
                <div>
                  <div className="panel-title">SELECTION DETAILS</div>
                  <div className="panel-subtitle">
                    {selectedNode
                      ? "State metadata"
                      : selectedEdge
                        ? "Transition metadata"
                        : "Select a state or transition"}
                  </div>
                </div>
              </div>
              {selectedNode ? (
                <div className="detail-content">
                  <strong>{selectedNode.key}</strong>
                  <dl>
                    <dt>Type</dt>
                    <dd>{selectedNode.type}</dd>
                    <dt>Stable ID</dt>
                    <dd>{selectedNode.id}</dd>
                    <dt>Parent</dt>
                    <dd>{selectedNode.parent ?? "Root"}</dd>
                    <dt>Initial</dt>
                    <dd>{selectedNode.initial ?? "—"}</dd>
                    {selectedNode.type === "history" && (
                      <>
                        <dt>History depth</dt>
                        <dd>{selectedNode.history ?? "shallow"}</dd>
                        <dt>Default target</dt>
                        <dd>
                          {selectedNode.historyTarget ?? "Parent initial"}
                        </dd>
                      </>
                    )}
                    <dt>Invocations</dt>
                    <dd>
                      {selectedNode.invokes
                        .map((invoke) => `${invoke.id} · ${invoke.src}`)
                        .join(", ") || "None"}
                    </dd>
                    <dt>Tags</dt>
                    <dd>{selectedNode.tags.join(", ") || "None"}</dd>
                  </dl>
                </div>
              ) : selectedEdge ? (
                <div className="detail-content">
                  <strong>
                    {selectedEdge.event === "*"
                      ? "wildcard *"
                      : selectedEdge.event}
                  </strong>
                  <dl>
                    <dt>Source</dt>
                    <dd>
                      {graph.nodes.find(
                        (node) => node.id === selectedEdge.source,
                      )?.parent === undefined
                        ? "ROOT · "
                        : ""}
                      {selectedEdge.source}
                    </dd>
                    <dt>Type / event</dt>
                    <dd>
                      {selectedEdge.kind} ·{" "}
                      {selectedEdge.event === "*"
                        ? "wildcard *"
                        : selectedEdge.event}
                    </dd>
                    <dt>Alternative order</dt>
                    <dd>{selectedEdge.order + 1}</dd>
                    <dt>Targets</dt>
                    <dd>
                      {selectedEdge.targets.join(", ") || "None · targetless"}
                    </dd>
                    <dt>Forbidden</dt>
                    <dd>
                      {selectedEdge.forbidden ? "Yes · consumes event" : "No"}
                    </dd>
                    <dt>Delay / invocation</dt>
                    <dd>
                      {selectedEdge.delay ?? selectedEdge.invocationId ?? "—"}
                    </dd>
                    <dt>Guard</dt>
                    <dd>
                      {selectedEdge.guard ?? "None · unguarded alternative"}
                    </dd>
                    <dt>Actions</dt>
                    <dd>{selectedEdge.actions.join(", ") || "None"}</dd>
                    <dt>Self / reenter</dt>
                    <dd>
                      {String(
                        selectedEdge.targets.includes(selectedEdge.source),
                      )}{" "}
                      / {String(selectedEdge.reenter)}
                    </dd>
                  </dl>
                </div>
              ) : (
                <div className="empty-details">
                  Transition guards, actions, final states, and service
                  invocations appear here.
                </div>
              )}
              <div className="condition-list" aria-label="All graph handlers">
                {graph.edges.map((edge) => (
                  <button
                    key={edge.id}
                    className="condition-row"
                    onClick={() => setSelected({ type: "edge", id: edge.id })}
                  >
                    <span>
                      {edge.kind} · {edge.event}
                      {edge.delay !== undefined ? ` · delay ${edge.delay}` : ""}
                      {edge.invocationId ? ` · ${edge.invocationId}` : ""} ·
                      alternative {edge.order + 1}
                    </span>
                    <small>
                      {edge.forbidden
                        ? "forbidden"
                        : edge.guard
                          ? `guard ${edge.guard}`
                          : edge.order > 0
                            ? "unguarded fallback"
                            : "unguarded handler"}{" "}
                      · {describeDecision(edge.id, inspections)}
                    </small>
                  </button>
                ))}
              </div>
            </section>
          </aside>
        </section>
        <section className="lower-grid">
          <section className="panel composer-panel">
            <div className="panel-head">
              <div>
                <div className="panel-title">EVENT COMPOSER</div>
                <div className="panel-subtitle">
                  Payload is parsed and validated before actor send
                </div>
              </div>
              <span className="local-pill mini">
                <span /> LOCAL ONLY
              </span>
            </div>
            <div className="composer-row">
              <label>
                Event
                <select
                  value={eventType}
                  onChange={(event) => changeEvent(event.target.value)}
                >
                  {Object.keys(eventExamples).map((type) => (
                    <option key={type}>{type}</option>
                  ))}
                </select>
              </label>
              <button
                className="secondary-button example-button"
                onClick={() => setPayload(eventExample(eventType))}
              >
                Load example
              </button>
            </div>
            <label className="payload-label">
              JSON payload
              <textarea
                value={payload}
                onChange={(event) => setPayload(event.target.value)}
                spellCheck={false}
              />
            </label>
            {eventError && (
              <div className="validation-error" role="alert">
                {eventError}
              </div>
            )}
            <div className="composer-foot">
              <span>
                {historic
                  ? "History is read-only. Return to latest to send events."
                  : importedGraph
                    ? "Imported graph is metadata only."
                    : "Invalid payloads are never sent."}
              </span>
              <button
                className="primary-button"
                onClick={composerSend}
                disabled={historic || importedGraph !== null}
              >
                Send event <span>↗</span>
              </button>
            </div>
          </section>
          <section className="panel timeline-panel">
            <div className="panel-head">
              <div>
                <div className="panel-title">INSPECTION TIMELINE</div>
                <div className="panel-subtitle">
                  Recent actor snapshots · bounded to 48 entries
                </div>
              </div>
              <button
                className="text-button"
                onClick={() => {
                  setTimeline([])
                  setSelectedTimeline(null)
                }}
              >
                Clear
              </button>
            </div>
            <div className="timeline-list">
              {timeline.length === 0 ? (
                <div className="timeline-empty">
                  Start the actor or send an event to capture an inspection
                  snapshot.
                </div>
              ) : (
                timeline.map((item) => (
                  <button
                    key={item.id}
                    className={`timeline-entry ${selectedTimeline?.id === item.id ? "selected" : ""}`}
                    onClick={() => setSelectedTimeline(item)}
                  >
                    <span className="timeline-line">
                      <i />
                    </span>
                    <span className="timeline-info">
                      <strong>{item.event}</strong>
                      <small>
                        {item.state}
                        {item.changed.length
                          ? ` · ${item.changed.join("; ")}`
                          : " · no context changes"}
                      </small>
                    </span>
                    <time>{item.at}</time>
                  </button>
                ))
              )}
            </div>
            <div className="timeline-footer">
              <span>{timeline.length} / 48 snapshots</span>
              {selectedTimeline && (
                <button
                  className="text-button"
                  onClick={() => setSelectedTimeline(null)}
                >
                  Return to latest ↗
                </button>
              )}
            </div>
          </section>
        </section>
      </main>
      <footer className="app-footer">
        <span>
          Relayweave Statecharts <b>·</b> local visual workbench
        </span>
        <span>
          Graph structure is metadata; live effects stay in this browser
          session.
        </span>
      </footer>
    </div>
  )
}
