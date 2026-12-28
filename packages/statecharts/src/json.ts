import type { JsonValue } from "./types.js"

/** Copies only inert, losslessly JSON-round-trippable data; never calls getters or toJSON. */
export function jsonValue(
  value: unknown,
  path: string,
  ancestors = new Set<object>(),
): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return value

  if (
    typeof value === "number" &&
    Number.isFinite(value) &&
    !Object.is(value, -0)
  )
    return value

  if (typeof value !== "object" || value === null)
    throw new TypeError(`${path}: expected JSON-safe data`)

  if (ancestors.has(value))
    throw new TypeError(`${path}: cyclic data cannot be persisted`)
  const prototype: unknown = Object.getPrototypeOf(value)

  if (
    Array.isArray(value)
      ? prototype !== Array.prototype
      : prototype !== Object.prototype && prototype !== null
  ) {
    throw new TypeError(
      `${path}: class instances need application serialization before checkpointing`,
    )
  }

  if (Object.getOwnPropertySymbols(value).length !== 0)
    throw new TypeError(`${path}: symbol keys cannot be persisted`)
  ancestors.add(value)

  try {
    if (Array.isArray(value)) {
      if (Object.getOwnPropertyNames(value).length !== value.length + 1)
        throw new TypeError(
          `${path}: sparse arrays or extra array properties cannot be persisted`,
        )

      return Array.from({ length: value.length }, (_, index) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index))

        if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
          throw new TypeError(
            `${path}[${index}]: sparse/accessor/non-enumerable array data cannot be persisted`,
          )

        return jsonValue(descriptor.value, `${path}[${index}]`, ancestors)
      })
    }

    return Object.fromEntries(
      Object.getOwnPropertyNames(value).map((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key)!

        if (!("value" in descriptor) || !descriptor.enumerable)
          throw new TypeError(
            `${path}.${key}: accessors/non-enumerable data cannot be persisted`,
          )

        return [key, jsonValue(descriptor.value, `${path}.${key}`, ancestors)]
      }),
    )
  } finally {
    ancestors.delete(value)
  }
}
