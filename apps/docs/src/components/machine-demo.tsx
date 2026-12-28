import type { EventObject, Machine } from "@relayweave/statecharts"
import { useMachine } from "@relayweave/statecharts-react"
import {
  createInspectionRecorder,
  useInspectionLog,
} from "@relayweave/statecharts-explorer/ui"
import { RotateCcw } from "lucide-react"
import { type ReactNode, useState } from "react"
import { MachineDiagram } from "@/components/machine-diagram"

interface MachineDemoProps<
  C,
  E extends EventObject,
  O,
  Em extends EventObject,
> {
  machine: Machine<C, E, undefined, O, Em>
  /** Events offered as buttons. Each is enabled only when `snapshot.can(event)`. */
  events: readonly NoInfer<E>[]
  /** Hide the diagram for machines that are too large to read inline. */
  diagram?: boolean
}

/**
 * Runs a documentation machine in the browser with the real engine and React
 * binding. Remounting with a new key restarts the actor from its initial state.
 */
export function MachineDemo<
  C,
  E extends EventObject,
  O,
  Em extends EventObject,
>(props: MachineDemoProps<C, E, O, Em>) {
  const [run, setRun] = useState(0)

  return (
    <div className="not-prose my-6 overflow-hidden rounded-xl border bg-fd-card">
      <div className="flex items-center justify-between border-b px-4 py-2 text-xs text-fd-muted-foreground">
        <span className="flex items-center gap-2">
          <span className="size-2 rounded-full bg-rw-accent" />
          Live: running the real engine in your browser
        </span>
        <button
          type="button"
          onClick={() => setRun((value) => value + 1)}
          className="flex items-center gap-1 rounded-md px-2 py-1 hover:bg-fd-accent hover:text-fd-accent-foreground"
        >
          <RotateCcw className="size-3.5" />
          Reset
        </button>
      </div>
      <DemoRun key={run} {...props} />
    </div>
  )
}

function DemoRun<C, E extends EventObject, O, Em extends EventObject>({
  machine,
  events,
  diagram = true,
}: MachineDemoProps<C, E, O, Em>) {
  const [recorder] = useState(() => createInspectionRecorder({ limit: 100 }))
  const [snapshot, send] = useMachine(machine, { inspect: recorder.inspect })
  const { records } = useInspectionLog(recorder)
  const [log, setLog] = useState<readonly string[]>([])

  return (
    <div>
      <div className="min-w-0 p-4">
        {diagram ? (
          <MachineDiagram
            machine={machine}
            active={snapshot.active}
            records={records}
            framed={false}
          />
        ) : null}
        <div className="flex flex-wrap gap-2">
          {events.map((event) => (
            <button
              key={JSON.stringify(event)}
              type="button"
              title={JSON.stringify(event)}
              disabled={snapshot.status !== "active" || !snapshot.can(event)}
              onClick={() => {
                send(event)
                setLog((entries) => [...entries.slice(-7), event.type])
              }}
              className="rounded-md border px-3 py-1.5 font-mono text-xs transition-colors enabled:hover:border-rw-accent enabled:hover:text-rw-accent disabled:opacity-40"
            >
              {event.type}
            </button>
          ))}
        </div>
      </div>
      <dl className="grid min-w-0 gap-x-6 gap-y-3 border-t p-4 font-mono text-xs sm:grid-cols-2 md:grid-cols-[minmax(0,1fr)_5rem_minmax(0,1.5fr)_minmax(0,1.5fr)]">
        <Field label="value">{JSON.stringify(snapshot.value)}</Field>
        <Field label="status">{snapshot.status}</Field>
        <Field label="context">
          <pre className="whitespace-pre-wrap break-all">
            {JSON.stringify(snapshot.context, null, 2)}
          </pre>
        </Field>
        <Field label="sent">{log.length === 0 ? "-" : log.join(" → ")}</Field>
      </dl>
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="mb-1 text-fd-muted-foreground">{label}</dt>
      <dd className="text-fd-foreground wrap-anywhere">{children}</dd>
    </div>
  )
}
