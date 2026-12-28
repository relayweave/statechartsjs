import type { GraphEdge, GraphModel, GraphNode } from "@relayweave/statecharts"

/** A machine's source file as the code view shows it. */
export interface MachineSource {
  readonly file: string
  readonly text: string
  /** One-based line where the machine export starts. */
  readonly line: number
}

/** One-based, inclusive line span. */
export interface LineRange {
  readonly start: number
  readonly end: number
}

export type TokenKind =
  | "keyword"
  | "string"
  | "comment"
  | "number"
  | "type"
  | "plain"

export interface HighlightToken {
  readonly kind: TokenKind
  readonly text: string
}

interface Token {
  readonly kind: TokenKind | "space"
  readonly text: string
  /** One-based line of the token's first character. */
  readonly line: number
  /** One-based line of the token's last character. */
  readonly endLine: number
}

const keywords = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "class",
  "const",
  "continue",
  "default",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "for",
  "from",
  "function",
  "if",
  "import",
  "in",
  "interface",
  "let",
  "new",
  "null",
  "of",
  "return",
  "satisfies",
  "switch",
  "this",
  "true",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "yield",
])
const identifierStart = /[A-Za-z_$]/
const identifierPart = /[\w$]/

function countLines(text: string): number {
  let count = 0

  for (const char of text) if (char === "\n") count++

  return count
}

/** Lightweight TypeScript lexer: enough to colour source and match braces. */
function tokenize(text: string): Token[] {
  const tokens: Token[] = []
  let index = 0
  let line = 1

  const push = (kind: Token["kind"], end: number): void => {
    const value = text.slice(index, end)
    const lines = countLines(value)

    tokens.push({ kind, text: value, line, endLine: line + lines })
    line += lines
    index = end
  }

  while (index < text.length) {
    const char = text[index]!
    const next = text[index + 1]

    if (/\s/.test(char)) {
      let end = index + 1

      while (end < text.length && /\s/.test(text[end]!)) end++
      push("space", end)
    } else if (char === "/" && next === "/") {
      const newline = text.indexOf("\n", index)

      push("comment", newline < 0 ? text.length : newline)
    } else if (char === "/" && next === "*") {
      const close = text.indexOf("*/", index + 2)

      push("comment", close < 0 ? text.length : close + 2)
    } else if (char === '"' || char === "'") {
      let end = index + 1

      while (end < text.length && text[end] !== char && text[end] !== "\n")
        end += text[end] === "\\" ? 2 : 1
      push("string", Math.min(end + 1, text.length))
    } else if (char === "`") {
      let end = index + 1
      let depth = 0

      while (end < text.length) {
        const current = text[end]!

        if (current === "\\") end += 2
        else if (current === "$" && text[end + 1] === "{") {
          depth++
          end += 2
        } else if (current === "}" && depth > 0) {
          depth--
          end++
        } else if (current === "`" && depth === 0) break
        else end++
      }

      push("string", Math.min(end + 1, text.length))
    } else if (/[0-9]/.test(char)) {
      let end = index + 1

      while (end < text.length && /[\w.]/.test(text[end]!)) end++
      push("number", end)
    } else if (identifierStart.test(char)) {
      let end = index + 1

      while (end < text.length && identifierPart.test(text[end]!)) end++
      const word = text.slice(index, end)

      push(
        keywords.has(word) ? "keyword" : /^[A-Z]/.test(word) ? "type" : "plain",
        end,
      )
    } else push("plain", index + 1)
  }

  return tokens
}

/** Source split into lines of coloured runs, ready to render. */
export function highlightLines(text: string): HighlightToken[][] {
  const lines: HighlightToken[][] = [[]]

  for (const token of tokenize(text)) {
    const parts = token.text.split("\n")

    for (const [index, part] of parts.entries()) {
      if (index > 0) lines.push([])

      if (part)
        lines[lines.length - 1]!.push({
          kind: token.kind === "space" ? "plain" : token.kind,
          text: part,
        })
    }
  }

  return lines
}

interface Entry {
  readonly key: string
  /** First and last significant token of the whole `key: value` entry. */
  readonly first: number
  readonly last: number
  /** First token of the value, or the key when it is shorthand. */
  readonly value: number
}

class Syntax {
  readonly tokens: Token[]

  constructor(text: string) {
    this.tokens = tokenize(text).filter(
      (token) => token.kind !== "space" && token.kind !== "comment",
    )
  }

  private closer(open: number): number {
    let depth = 0

    for (let index = open; index < this.tokens.length; index++) {
      const text = this.tokens[index]!.text

      if (text === "{" || text === "[" || text === "(") depth++
      else if (text === "}" || text === "]" || text === ")") {
        depth--

        if (depth === 0) return index
      }
    }

    return this.tokens.length - 1
  }

  /** The object literal's `key: value` entries, split at top-level commas. */
  entries(open: number): Entry[] {
    const close = this.closer(open)
    const entries: Entry[] = []
    let first = open + 1
    let depth = 0

    for (let index = open + 1; index <= close; index++) {
      const text = this.tokens[index]!.text
      const boundary = index === close || (depth === 0 && text === ",")

      if (boundary) {
        if (index > first) {
          const token = this.tokens[first]!
          const key =
            token.kind === "string" ? token.text.slice(1, -1) : token.text
          const colon = this.tokens[first + 1]?.text === ":"

          if (token.text !== "...")
            entries.push({
              key,
              first,
              last: index - 1,
              value: colon ? first + 2 : first,
            })
        }

        first = index + 1
      } else if (text === "{" || text === "[" || text === "(") depth++
      else if (text === "}" || text === "]" || text === ")") depth--
    }

    return entries
  }

  /** The config object passed to the `createMachine` call after `line`. */
  config(line: number): number | undefined {
    const start = this.tokens.findIndex((token) => token.line >= line)

    if (start < 0) return undefined

    for (let index = start; index < this.tokens.length; index++) {
      if (this.tokens[index]!.text !== "createMachine") continue
      const open = this.tokens.findIndex(
        (token, at) => at > index && token.text === "(",
      )

      return open >= 0 && this.tokens[open + 1]?.text === "{"
        ? open + 1
        : undefined
    }

    return undefined
  }

  range(entry: Entry): LineRange {
    return {
      start: this.tokens[entry.first]!.line,
      end: this.tokens[entry.last]!.endLine,
    }
  }

  /** Walks `keys` through nested object literals; reports whether every key matched. */
  walk(
    config: number,
    keys: readonly string[],
  ): { readonly range?: LineRange; readonly complete: boolean } {
    let open = config
    let range: LineRange | undefined

    for (const [index, key] of keys.entries()) {
      const entry = this.entries(open).find((item) => item.key === key)

      if (!entry) return { ...(range ? { range } : {}), complete: false }
      range = this.range(entry)

      if (index === keys.length - 1) return { range, complete: true }

      if (this.tokens[entry.value]?.text !== "{")
        return { range, complete: false }
      open = entry.value
    }

    return { ...(range ? { range } : {}), complete: keys.length === 0 }
  }
}

const syntaxes = new WeakMap<MachineSource, Syntax>()

function syntaxOf(source: MachineSource): Syntax {
  let syntax = syntaxes.get(source)

  if (!syntax) {
    syntax = new Syntax(source.text)
    syntaxes.set(source, syntax)
  }

  return syntax
}

/** Keys from the machine config down to the state, `["states", "a", "states", "b"]`. */
function statePath(
  node: GraphNode,
  byId: ReadonlyMap<string, GraphNode>,
): string[] {
  const keys: string[] = []
  let current: GraphNode | undefined = node

  while (current?.parent) {
    keys.unshift("states", current.key)
    current = byId.get(current.parent)
  }

  return keys
}

function pick(
  syntax: Syntax,
  config: number,
  candidates: readonly (readonly string[])[],
): LineRange | undefined {
  let partial: LineRange | undefined

  for (const keys of candidates) {
    const found = syntax.walk(config, keys)

    if (found.complete) return found.range
    partial ??= found.range
  }

  return partial
}

/** Lines of a state's definition; the machine's start line when it cannot be found. */
export function locateState(
  source: MachineSource,
  graph: GraphModel,
  stateId: string,
): LineRange {
  const fallback = { start: source.line, end: source.line }
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const node = byId.get(stateId)
  const syntax = syntaxOf(source)
  const config = syntax.config(source.line)

  if (!node || config === undefined || !node.parent) return fallback

  const found = syntax.walk(config, statePath(node, byId))

  return found.complete && found.range ? found.range : fallback
}

function transitionKeys(edge: GraphEdge): string[][] {
  switch (edge.kind) {
    case "event":
      return [["on", edge.event]]
    case "always":
      return [["always"]]
    case "after":
      return [["after", String(edge.delay)]]
    case "done":
      return [["onDone"], ["invoke", "onDone"]]
    case "error":
      return [["onError"], ["invoke", "onError"]]
  }
}

/** Lines of a transition's declaration, falling back to its source state. */
export function locateTransition(
  source: MachineSource,
  graph: GraphModel,
  edgeId: string,
): LineRange {
  const edge = graph.edges.find((item) => item.id === edgeId)

  if (!edge) return { start: source.line, end: source.line }
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const node = byId.get(edge.source)
  const syntax = syntaxOf(source)
  const config = syntax.config(source.line)

  if (!node || config === undefined)
    return { start: source.line, end: source.line }
  const base = statePath(node, byId)

  return (
    pick(
      syntax,
      config,
      transitionKeys(edge).map((keys) => [...base, ...keys]),
    ) ?? { start: source.line, end: source.line }
  )
}
