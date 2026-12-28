import type { EventObject, Machine } from "./types.js"

type Logic = {
  readonly logicType: "promise" | "callback"
  readonly run: (...args: never[]) => unknown
}

/** The input a service or child machine expects (`input` of its `invoke`). */
export type ActorInput<T> = T extends Logic
  ? Parameters<T["run"]>[0]
  : T extends Machine<
        infer _C,
        infer _E,
        infer I,
        infer _O,
        infer _Em,
        infer _P
      >
    ? I
    : unknown

/**
 * What a service or child machine produces: the type of `event.output` in its `onDone`
 * transition.
 */
export type ActorOutput<T> = T extends { readonly logicType: "callback" }
  ? void
  : T extends Logic
    ? Awaited<ReturnType<T["run"]>>
    : T extends Machine<
          infer _C,
          infer _E,
          infer _I,
          infer O,
          infer _Em,
          infer _P
        >
      ? O
      : unknown

/** Service sendBack events; child-machine emitted output is not forwarded. */
export type SourceEmissions<T> = T extends Logic
  ? Parameters<T["run"]> extends [
      unknown,
      unknown,
      (event: infer E extends EventObject) => void,
      ...unknown[],
    ]
    ? E
    : never
  : never
