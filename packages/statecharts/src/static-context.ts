/** Builtins structuredClone reproduces with their prototype intact. */
const clonable: ReadonlySet<unknown> = new Set<unknown>([
  Date.prototype,
  RegExp.prototype,
  ArrayBuffer.prototype,
  Error.prototype,
])

function reject(at: string, reason: string): never {
  throw new TypeError(
    `${at}: ${reason}. Static context is cloned with structuredClone for every actor; use a context factory instead: context: () => ({ ... })`,
  )
}

/**
 * Static `context` objects are cloned with `structuredClone` for every actor. Reject what that
 * cannot reproduce faithfully (functions, symbols, class instances) when the machine is created,
 * not when the first actor starts or, worse, when a lost method is first called.
 */
export function validateStaticContext(value: unknown, path: string): void {
  const seen = new Set<object>()

  const visit = (item: unknown, at: string): void => {
    if (typeof item === "function" || typeof item === "symbol")
      reject(at, `is a ${typeof item}, which cannot be cloned`)

    if (typeof item !== "object" || item === null || seen.has(item)) return
    seen.add(item)

    if (Array.isArray(item)) {
      item.forEach((entry, index) => visit(entry, `${at}[${index}]`))

      return
    }

    const prototype: unknown = Object.getPrototypeOf(item)

    if (item instanceof Map) {
      for (const [key, entry] of item) {
        visit(key, `${at}.keys()`)
        visit(entry, `${at}.get(${String(key)})`)
      }
    } else if (item instanceof Set) {
      for (const entry of item) visit(entry, `${at}.values()`)
    } else if (prototype === Object.prototype || prototype === null) {
      for (const [key, entry] of Object.entries(item))
        visit(entry, `${at}.${key}`)
    } else if (!clonable.has(prototype) && !ArrayBuffer.isView(item)) {
      const { name } = item.constructor

      reject(
        at,
        `is ${name ? `a ${name} instance` : "an object"} with a custom prototype, which cloning would turn into a plain object`,
      )
    }
  }

  visit(value, path)
}
