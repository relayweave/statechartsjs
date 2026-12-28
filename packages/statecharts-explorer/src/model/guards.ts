/**
 * The graph names a guard after its function. Inline arrow guards have no
 * name of their own: the engine reports `inline`, or the property name `guard`
 * the arrow was assigned to.
 */
export function isInlineGuard(name: string): boolean {
  return name === "inline" || name === "guard"
}

/** A guard as it reads on a transition label: its name, or `inline`. */
export function guardLabel(name: string): string {
  return isInlineGuard(name) ? "inline" : name
}
