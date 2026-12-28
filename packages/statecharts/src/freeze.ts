/** Subtrees this module has already frozen; later passes skip them, so cost follows new data. */
const frozen = new WeakSet<object>()

function isPlain(value: object): boolean {
  if (Array.isArray(value)) return true
  const prototype: unknown = Object.getPrototypeOf(value)

  return prototype === Object.prototype || prototype === null
}

/**
 * Deep-freezes plain objects and arrays in place and returns the same value.
 * Class instances, Maps, Sets, functions and other exotic objects are neither frozen nor
 * traversed. Accessors are never invoked.
 */
export function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || frozen.has(value))
    return value
  const pending: object[] = [value]

  while (pending.length) {
    const target = pending.pop()!

    if (frozen.has(target) || !isPlain(target)) continue
    frozen.add(target)
    Object.freeze(target)

    for (const key of Reflect.ownKeys(target)) {
      const descriptor = Object.getOwnPropertyDescriptor(target, key)

      if (
        descriptor &&
        "value" in descriptor &&
        typeof descriptor.value === "object" &&
        descriptor.value !== null
      )
        pending.push(descriptor.value)
    }
  }

  return value
}

/**
 * Freezes a context object the engine just built with object spread. Spread copies only
 * data properties, so they are read directly instead of through descriptors; values are
 * frozen with `deepFreeze`, which skips subtrees frozen by earlier updates.
 */
export function freezeSpread<T extends object>(value: T): T {
  // Not recorded in `frozen`: if this object is later nested in another context,
  // `deepFreeze` re-reads its keys, and every child it reaches is already recorded.
  Object.freeze(value)

  for (const key of Reflect.ownKeys(value)) {
    const child: unknown = value[key as keyof T]

    if (typeof child === "object" && child !== null) deepFreeze(child)
  }

  return value
}

const mutationFailure =
  /not extensible|read[- ]only|Cannot (?:delete|define|add) property|non-configurable/i

/**
 * Explains the engine-specific TypeError raised when user code mutates the frozen context.
 * Other failures pass through untouched; the original error stays available as `cause`.
 */
export function explainFrozenContext(error: unknown, path: string): unknown {
  if (!(error instanceof TypeError) || !mutationFailure.test(error.message))
    return error

  return new TypeError(
    `${path}: context is frozen, so actions, guards and assign callbacks cannot mutate it (${error.message}). Return the changed values from assign(...) instead.`,
    { cause: error },
  )
}
