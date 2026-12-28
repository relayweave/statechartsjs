//#region machine
import { assign, event, payload, setup } from "@relayweave/statecharts"

export type StepperContext = { label: string; count: number }

export const stepper = setup<{
  context: StepperContext
  input: { label: string }
}>()({
  events: { ADD: payload<{ amount: number }>(), RESET: event() },
})
  .extend({
    actions: {
      announce: ({ context }) => {
        document.title = `Stepper: ${context.label}`
      },
    },
    guards: { hasCount: ({ context }) => context.count > 0 },
  })
  .createMachine({
    version: "1",
    context: ({ input }) => ({ label: input.label, count: 0 }),
    entry: "announce",
    initial: "counting",
    states: {
      counting: {
        on: {
          ADD: {
            actions: assign(({ context, event: add }) => ({
              count: context.count + add.amount,
            })),
          },
          RESET: { guard: "hasCount", actions: assign({ count: 0 }) },
        },
      },
    },
  })
//#endregion machine

//#region use-machine
import { useMachine } from "@relayweave/statecharts-react"

export function Stepper({ label }: { label: string }) {
  const [snapshot, send] = useMachine(stepper, { input: { label } })

  return (
    <section>
      <h2>{snapshot.context.label}</h2>
      <output>{snapshot.context.count}</output>
      <button onClick={() => send({ type: "ADD", amount: 1 })}>Add</button>
      <button
        disabled={!snapshot.can({ type: "RESET" })}
        onClick={() => send({ type: "RESET" })}
      >
        Reset
      </button>
    </section>
  )
}
//#endregion use-machine

//#region selectors
import type { ActorFrom } from "@relayweave/statecharts"
import { useActorRef, useSelector } from "@relayweave/statecharts-react"

export type StepperActor = ActorFrom<typeof stepper>

/** Re-renders only when the selected value changes under `compare`. */
const sameSummary = (
  a: { label: string; count: number },
  b: { label: string; count: number },
) => a.label === b.label && a.count === b.count

export function Summary({ actor }: { actor: StepperActor }) {
  const summary = useSelector(
    actor,
    (snapshot) => ({
      label: snapshot.context.label,
      count: snapshot.context.count,
    }),
    sameSummary,
  )

  return (
    <p>
      {summary.label}: {summary.count}
    </p>
  )
}

export function Parity({ actor }: { actor: StepperActor }) {
  // Primitives need no custom equality: Object.is is the default.
  const parity = useSelector(actor, (snapshot) =>
    snapshot.context.count % 2 === 0 ? "even" : "odd",
  )

  return <p>{parity}</p>
}

export function SteppedPanel({ label }: { label: string }) {
  const actor = useActorRef(stepper, { input: { label } })

  return (
    <div>
      <Summary actor={actor} />
      <Parity actor={actor} />
      <button onClick={() => actor.send({ type: "ADD", amount: 1 })}>
        Add
      </button>
    </div>
  )
}
//#endregion selectors

//#region own-machine
import { useState } from "react"

export function createLimited(max: number) {
  return setup<{ context: { count: number } }>()({
    events: { ADD: event() },
  }).createMachine({
    context: { count: 0 },
    initial: "counting",
    states: {
      counting: {
        always: {
          guard: ({ context }) => context.count >= max,
          target: "full",
        },
        on: {
          ADD: {
            actions: assign(({ context }) => ({ count: context.count + 1 })),
          },
        },
      },
      full: {},
    },
  })
}

export function Limited({ max }: { max: number }) {
  // Built once for this component. A machine created in the render body would
  // be a new machine on every render.
  const [machine] = useState(() => createLimited(max))
  const [snapshot, send] = useMachine(machine)

  return (
    <button
      disabled={snapshot.matches("full")}
      onClick={() => send({ type: "ADD" })}
    >
      {snapshot.context.count} of {max}
    </button>
  )
}
//#endregion own-machine

//#region errors
import type { ReactNode } from "react"
import { Component } from "react"
import { useThrowOnError } from "@relayweave/statecharts-react"

export const flaky = setup()({ events: { BREAK: event() } }).createMachine({
  initial: "ready",
  states: {
    ready: {
      on: {
        BREAK: {
          actions: () => {
            throw new Error("the machine broke")
          },
        },
      },
    },
  },
})

/** Shows a failure inline: `status` is `"error"` once an action or service throws unhandled. */
export function StatusLine({ actor }: { actor: ActorFrom<typeof flaky> }) {
  const failure = useSelector(actor, (snapshot) =>
    snapshot.status === "error" ? String(snapshot.error) : null,
  )

  return <p>{failure ?? "running"}</p>
}

/** Hands the failure to the nearest error boundary instead. */
export function Guarded() {
  const actor = useActorRef(flaky)

  useThrowOnError(actor)

  return <button onClick={() => actor.send({ type: "BREAK" })}>Break</button>
}

export class Boundary extends Component<
  { children: ReactNode; onReset: () => void },
  { failure: unknown }
> {
  override state: { failure: unknown } = { failure: null }

  static getDerivedStateFromError(failure: unknown) {
    return { failure }
  }

  override render() {
    return this.state.failure === null ? (
      this.props.children
    ) : (
      <button onClick={this.props.onReset}>
        Failed: {String(this.state.failure)}. Try again
      </button>
    )
  }
}

export function GuardedScreen() {
  // A new key remounts the boundary and the owner, which creates a new actor.
  const [attempt, setAttempt] = useState(0)

  return (
    <Boundary key={attempt} onReset={() => setAttempt((value) => value + 1)}>
      <Guarded />
    </Boundary>
  )
}
//#endregion errors

//#region visibility
import { Activity } from "react"

export function Hideable({ visible }: { visible: boolean }) {
  return (
    <Activity mode={visible ? "visible" : "hidden"}>
      <Stepper label="Hideable" />
    </Activity>
  )
}
//#endregion visibility

//#region restore
export function decodeStepperContext(value: unknown): StepperContext {
  if (
    typeof value !== "object" ||
    value === null ||
    !("label" in value) ||
    typeof value.label !== "string" ||
    !("count" in value) ||
    typeof value.count !== "number" ||
    !Number.isSafeInteger(value.count)
  )
    throw new TypeError("invalid stepper context")

  return { label: value.label, count: value.count }
}

export function RestoredStepper({ checkpoint }: { checkpoint: unknown }) {
  const actor = useActorRef(stepper, {
    snapshot: checkpoint,
    restore: { context: decodeStepperContext },
  })
  const count = useSelector(actor, (snapshot) => snapshot.context.count)

  return <output>{count}</output>
}

export function invalidOptions(checkpoint: unknown): void {
  // @ts-expect-error pass input or a checkpoint, never both
  useActorRef(stepper, {
    input: { label: "x" },
    snapshot: checkpoint,
    restore: { context: decodeStepperContext },
  })
}
//#endregion restore

//#region server
import { renderToString } from "react-dom/server"

export function renderOnServer(label: string): string {
  return renderToString(<Stepper label={label} />)
}
//#endregion server
