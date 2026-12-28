import { expectTypeOf } from "vitest"
import { setup } from "../src/index.js"
import { defineScenario, recordScenario } from "../src/verification.js"
import type {
  ScenarioDefinition,
  ScenarioRecording,
} from "../src/verification.js"

export function checkedScenarioContracts(): void {
  const machine = setup({
    types: {} as {
      events: { type: "EDIT"; value: number } | { type: "PUBLISH" }
      input: { title: string }
    },
  }).createMachine({ initial: "editing", states: { editing: {} } })

  const definition = defineScenario(machine, {
    name: "typed scenario",
    input: { title: "draft" },
    steps: [
      { type: "event", event: { type: "EDIT", value: 3 } },
      { type: "event", event: { type: "PUBLISH" } },
    ],
  })

  expectTypeOf(definition).toEqualTypeOf<ScenarioDefinition>()

  // @ts-expect-error machine input is required for scenarios
  defineScenario(machine, { name: "missing input", steps: [] })
  defineScenario(machine, {
    name: "missing event payload",
    input: { title: "draft" },
    steps: [
      // @ts-expect-error event payload stays required
      { type: "event", event: { type: "EDIT" } },
    ],
  })
  defineScenario(machine, {
    name: "unknown event",
    input: { title: "draft" },
    steps: [
      // @ts-expect-error event type is restricted to the machine union
      { type: "event", event: { type: "DELETE" } },
    ],
  })

  const recording = recordScenario(machine, {
    name: "typed recording",
    input: { title: "draft" },
    steps: [{ type: "event", event: { type: "EDIT", value: 1 } }],
  })

  expectTypeOf(recording).toEqualTypeOf<
    Promise<
      ScenarioRecording<{ type: "EDIT"; value: number } | { type: "PUBLISH" }>
    >
  >()
}
