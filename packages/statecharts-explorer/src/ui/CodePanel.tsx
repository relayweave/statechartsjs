import { X } from "lucide-react"
import { useEffect, useMemo, useRef } from "react"
import type { ReactElement } from "react"
import { highlightLines } from "../model/source.js"
import type { LineRange, MachineSource } from "../model/source.js"

export type CodeState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly source: MachineSource }

/** Read-only source of the selected machine, scrolled to what is selected on the graph. */
export function CodePanel(props: {
  readonly state: CodeState
  /** What the highlighted lines are, for the header. */
  readonly subject: string
  /** Lines to mark; `null` marks nothing and shows the machine's start. */
  readonly highlight: LineRange | null
  readonly onClose: () => void
}): ReactElement {
  const { state, highlight } = props
  const body = useRef<HTMLDivElement>(null)
  const text = state.status === "ready" ? state.source.text : ""
  const lines = useMemo(() => highlightLines(text), [text])
  const focusLine =
    highlight?.start ?? (state.status === "ready" ? state.source.line : 1)

  useEffect(() => {
    const container = body.current
    const row = container?.querySelector<HTMLElement>(
      `[data-line="${focusLine}"]`,
    )

    if (container && row)
      container.scrollTop = Math.max(
        0,
        row.offsetTop - container.clientHeight / 3,
      )
  }, [focusLine, lines])

  return (
    <section className="rx-code-panel" aria-label="Source code">
      <header>
        <strong>
          {state.status === "ready" ? state.source.file : "Source"}
        </strong>
        {state.status === "ready" && (
          <small>
            {highlight
              ? `${props.subject} · line${highlight.end > highlight.start ? `s ${highlight.start}–${highlight.end}` : ` ${highlight.start}`}`
              : `Machine starts at line ${state.source.line}`}
          </small>
        )}
        <button
          type="button"
          className="rx-icon-button"
          aria-label="Close code"
          onClick={props.onClose}
        >
          <X size={14} />
        </button>
      </header>
      {state.status === "ready" ? (
        <div className="rx-code-body" ref={body} tabIndex={0}>
          {lines.map((tokens, index) => {
            const number = index + 1
            const marked =
              highlight !== null &&
              number >= highlight.start &&
              number <= highlight.end

            return (
              <div
                key={number}
                data-line={number}
                className={marked ? "rx-code-line is-marked" : "rx-code-line"}
              >
                <span className="rx-code-no" aria-hidden="true">
                  {number}
                </span>
                <code>
                  {tokens.length
                    ? tokens.map((token, at) => (
                        <span key={at} className={`tok-${token.kind}`}>
                          {token.text}
                        </span>
                      ))
                    : "\u200b"}
                </code>
              </div>
            )
          })}
        </div>
      ) : (
        <p className="rx-code-status">
          {state.status === "loading" ? "Loading source…" : state.message}
        </p>
      )}
    </section>
  )
}
