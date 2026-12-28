import { describe, expect, it } from "vitest"
import {
  appendBounded,
  contextChanges,
  parseEventPayload,
  validateComposerEvent,
} from "../src/app.js"

describe("workbench event boundary", () => {
  it("accepts JSON object payloads without altering their values", () => {
    expect(
      parseEventPayload('{"field":"email","value":"a@example.com"}'),
    ).toEqual({
      value: { field: "email", value: "a@example.com" },
    })
  })

  it("returns a useful parse error instead of producing a sendable payload", () => {
    const result = parseEventPayload('{"type":"RESET"')

    expect(result).toHaveProperty("error")
    expect("value" in result).toBe(false)
  })

  it("captures changed and removed context fields", () => {
    expect(
      contextChanges({ count: 1, label: "before" }, { count: 2, added: true }),
    ).toEqual(["count: 1 → 2", 'label: "before" → —', "added: — → true"])
    expect(contextChanges({ value: 1 }, { value: "1" })).toEqual([
      'value: 1 → "1"',
    ])
  })

  it("keeps timeline history bounded while retaining newest snapshots", () => {
    expect(appendBounded([1, 2, 3], 4, 3)).toEqual([2, 3, 4])
  })
  it("rejects a missing required event field with a usable explanation", () => {
    const result = validateComposerEvent("form", "FIELD_CHANGED", {
      field: "email",
    })

    expect(result).toEqual({
      error:
        'FIELD_CHANGED requires exactly {"field":"name"|"email","value":"string"}.',
    })
  })

  it("rejects unknown events and extra event properties before actor send", () => {
    expect(
      validateComposerEvent("parallel", "RUN_CHECKS", { code: "anything" }),
    ).toEqual({
      error: "RUN_CHECKS accepts an empty object payload.",
    })
    expect(validateComposerEvent("form", "EVAL", {})).toEqual({
      error: "EVAL is not supported by the form example.",
    })
  })

  it("validates interactive history and timer-related form events as their actual events", () => {
    expect(validateComposerEvent("form", "OPEN_NOTES", {})).toEqual({
      event: { type: "OPEN_NOTES" },
    })
    expect(validateComposerEvent("form", "RETURN_TO_REVIEW", {})).toEqual({
      event: { type: "RETURN_TO_REVIEW" },
    })
  })
})
