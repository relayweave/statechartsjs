import type { Actor, EventObject, EventTag, Machine } from "./types.js"
import { isRecord } from "./validation.js"

declare const payloadType: unique symbol

/** Authoring descriptor only; payload types are not runtime validators. */
export class EventDescriptor<P extends object> {
  readonly kind = "relayweave.event"
  declare private readonly [payloadType]: P
}

/**
 * The `events` option of `setup`: event names mapped to `event()` or `payload<T>()`
 * descriptors.
 */
export type EventMap = Readonly<Record<string, EventDescriptor<object>>>
/** The event union an `EventMap` declares: each key becomes `EventTag<key> & Payload`. */
export type EventsFromMap<M extends EventMap> = {
  [K in keyof M & string]: M[K] extends EventDescriptor<infer P>
    ? [keyof P] extends [never]
      ? EventTag<K>
      : EventTag<K> & P
    : never
}[keyof M & string]

/** Extracts the event union from a machine or actor. */
export type EventFrom<T> =
  T extends Machine<infer _C, infer E, infer _I, infer _O, infer _Em, infer _P>
    ? E
    : T extends Actor<
          infer _C,
          infer E,
          infer _I,
          infer _O,
          infer _Em,
          infer _P
        >
      ? E
      : never

/**
 * The event union of a setup: the explicit union from the contract, or the one declared by
 * the event map.
 */
export type SetupEvents<E extends EventObject, M extends EventMap> = [
  keyof M,
] extends [never]
  ? E
  : EventsFromMap<M>

/** An event map that must name at least one event with string-literal keys. */
export type CheckedEventMap<M extends EventMap> = M &
  (string extends keyof M
    ? "Event names must be string literals, for example { CLICK: event() }"
    : [keyof M] extends [never]
      ? "Declare at least one event, for example { CLICK: event() }. Explicit type arguments disable inference of the event map: use setup<Contract>()({ events })"
      : unknown)

/** Forbids declaring `events` in both the contract and the options. */
export type EventMapTypes<M extends EventMap> = [keyof M] extends [never]
  ? unknown
  : { readonly types?: { readonly events?: never } }

type PayloadKeys<P> = P extends unknown ? keyof P : never

type PayloadArguments<P> = 0 extends 1 & P
  ? [invalidPayload: never]
  : [P] extends [never]
    ? [invalidPayload: never]
    : [
          Extract<
            P,
            | readonly unknown[]
            | ((...args: never[]) => unknown)
            | (abstract new (...args: never[]) => unknown)
          >,
        ] extends [never]
      ? "type" extends PayloadKeys<P>
        ? [reservedTypeField: never]
        : []
      : [invalidPayload: never]

// Readonly<T> omits private nominal fields; freeze still returns this instance.
const descriptor = /* @__PURE__ */ Object.freeze(
  /* @__PURE__ */ new EventDescriptor<Record<never, never>>(),
) as EventDescriptor<Record<never, never>>

/**
 * Declares an event without a payload. Register it under the event name in
 * `setup({ events })`. Importing it as `event` and destructuring `{ event }` in a
 * callback shadows it; rename one side, for example `({ event: message }) => ...`.
 */
export function event(): EventDescriptor<Record<never, never>> {
  return descriptor
}

// `type` names the event, so a payload cannot define it; the error names the field.
type ReservedPayloadKeys<P> = {
  readonly [
    K in Extract<keyof P, "type">
  ]: "'type' is the event name and cannot be a payload field: rename it"
}

/**
 * Declares an event that carries fields. `T` is the payload without `type`, which
 * `setup` adds from the key you register the event under.
 *
 * Payload types are not runtime validators: validate data before you `send` it.
 *
 * @example
 * setup<{ context: Cart }>()({
 *   events: { ADD: payload<{ sku: string; quantity: number }>(), CLEAR: event() },
 * })
 */
export function payload<P extends object & ReservedPayloadKeys<P> = never>(
  ...check: PayloadArguments<P>
): EventDescriptor<P>
export function payload(): EventDescriptor<object> {
  return descriptor
}

/**
 * Throws a `TypeError` when `setup({ events })` is not a nonempty map of
 * `event()`/`payload<T>()` descriptors.
 */
export function validateEventMap(value: unknown, types: unknown): void {
  if (!isRecord(value) || Object.keys(value).length === 0)
    throw new TypeError(
      "setup.events: expected a nonempty event descriptor map",
    )

  if (isRecord(types) && Object.hasOwn(types, "events"))
    throw new TypeError(
      "setup.events: use the event map or types.events, not both",
    )

  for (const [name, declaration] of Object.entries(value)) {
    if (!name.trim() || name.startsWith("relayweave."))
      throw new TypeError(
        `setup.events.${name}: expected a nonempty application event name`,
      )

    if (declaration !== descriptor)
      throw new TypeError(
        `setup.events.${name}: expected event() or payload<T>()`,
      )
  }
}
