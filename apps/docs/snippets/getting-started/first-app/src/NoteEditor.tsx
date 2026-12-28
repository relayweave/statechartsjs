import { useMachine } from "@relayweave/statecharts-react"
import { noteMachine } from "./note.machine"

export function NoteEditor({
  machine = noteMachine,
}: {
  machine?: typeof noteMachine
}) {
  const [snapshot, send] = useMachine(machine)

  return (
    <form
      onSubmit={(submit) => {
        submit.preventDefault()
        send({ type: "SAVE" })
      }}
    >
      <label>
        Title
        <input
          value={snapshot.context.title}
          disabled={snapshot.matches("saving")}
          onChange={(change) =>
            send({ type: "EDIT", title: change.target.value })
          }
        />
      </label>

      <button type="submit" disabled={!snapshot.can({ type: "SAVE" })}>
        Save
      </button>
      <button
        type="button"
        disabled={!snapshot.can({ type: "CANCEL" })}
        onClick={() => send({ type: "CANCEL" })}
      >
        Cancel
      </button>

      {snapshot.matches("saving") && <p role="status">Saving…</p>}
      {snapshot.matches("saved") && (
        <p role="status">Saved as {snapshot.context.noteId}</p>
      )}
      {snapshot.matches("failed") && (
        <p role="alert">
          {snapshot.context.error}{" "}
          <button type="button" onClick={() => send({ type: "RETRY" })}>
            Retry
          </button>
        </p>
      )}
    </form>
  )
}
