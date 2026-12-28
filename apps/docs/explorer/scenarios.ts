import {
  defineScenario,
  serviceCases,
} from "@relayweave/statecharts/verification"
import { reviewMachine } from "@snippets/getting-started/quickstart/review"
import {
  noteMachine,
  saveNote,
} from "@snippets/getting-started/first-app/src/note.machine"
import {
  editorMachine,
  orderMachine,
  readerMachine,
  releaseMachine,
} from "@snippets/concepts/hierarchy-and-parallel"
import { retryMachine } from "@snippets/concepts/time-and-delays"

/**
 * Recorded walks through the documentation machines, shown in the explorer.
 * Every machine has some, including those that never finish: the explorer
 * plays any recording and reports which transitions they take.
 */

export const reviewScenarios = [
  defineScenario(reviewMachine, {
    name: "Publish a titled draft",
    steps: [
      { type: "event", event: { type: "SUBMIT" } },
      { type: "event", event: { type: "EDIT", title: "Statecharts 101" } },
      { type: "event", event: { type: "SUBMIT" } },
      { type: "event", event: { type: "APPROVE" } },
    ],
  }),
  defineScenario(reviewMachine, {
    name: "Rejected, edited and resubmitted",
    steps: [
      { type: "event", event: { type: "EDIT", title: "First draft" } },
      { type: "event", event: { type: "SUBMIT" } },
      { type: "event", event: { type: "REJECT" } },
      { type: "event", event: { type: "EDIT", title: "Second draft" } },
      { type: "event", event: { type: "SUBMIT" } },
      { type: "event", event: { type: "APPROVE" } },
    ],
  }),
]

export const orderScenarios = [
  defineScenario(orderMachine, {
    name: "Place an order",
    steps: [
      { type: "event", event: { type: "NEXT" } },
      { type: "event", event: { type: "NEXT" } },
      { type: "event", event: { type: "PLACE" } },
    ],
  }),
  defineScenario(orderMachine, {
    name: "Cancel during payment",
    steps: [
      { type: "event", event: { type: "NEXT" } },
      { type: "event", event: { type: "CANCEL" } },
    ],
  }),
]

export const releaseScenarios = [
  defineScenario(releaseMachine, {
    name: "Build and review finish in either order",
    steps: [
      { type: "event", event: { type: "REVIEW_APPROVED" } },
      { type: "event", event: { type: "BUILD_PASSED" } },
    ],
  }),
]

export const retryScenarios = [
  defineScenario(retryMachine, {
    name: "Succeed on the second attempt",
    steps: [
      { type: "timer", delay: 100 },
      { type: "event", event: { type: "FAIL" } },
      { type: "timer", delay: 200 },
      { type: "event", event: { type: "SUCCEED" } },
    ],
  }),
  defineScenario(retryMachine, {
    name: "Time out waiting for an answer",
    steps: [
      { type: "timer", delay: 100 },
      { type: "timer", delay: 5000 },
    ],
  }),
]

const noteServices = [
  serviceCases(saveNote, {
    resolve: [{ id: "note-1" }],
    reject: ["Save failed with 503"],
  }),
]

export const noteScenarios = [
  defineScenario(noteMachine, {
    name: "Save on the first try",
    services: noteServices,
    steps: [
      { type: "event", event: { type: "EDIT", title: "Release notes" } },
      { type: "event", event: { type: "SAVE" } },
      { type: "resolve", service: 0, outcome: 0 },
    ],
  }),
  defineScenario(noteMachine, {
    name: "Retry after a failed save",
    services: noteServices,
    steps: [
      { type: "event", event: { type: "EDIT", title: "Release notes" } },
      { type: "event", event: { type: "SAVE" } },
      { type: "reject", service: 0, outcome: 0 },
      { type: "event", event: { type: "RETRY" } },
      { type: "resolve", service: 1, outcome: 0 },
    ],
  }),
  defineScenario(noteMachine, {
    name: "Edit a saved note again",
    services: noteServices,
    steps: [
      { type: "event", event: { type: "EDIT", title: "Release notes" } },
      { type: "event", event: { type: "SAVE" } },
      { type: "resolve", service: 0, outcome: 0 },
      { type: "event", event: { type: "EDIT", title: "Release notes v2" } },
    ],
  }),
  defineScenario(noteMachine, {
    name: "Edit instead of retrying",
    services: noteServices,
    steps: [
      { type: "event", event: { type: "EDIT", title: "Draft" } },
      { type: "event", event: { type: "SAVE" } },
      { type: "reject", service: 0, outcome: 0 },
      { type: "event", event: { type: "EDIT", title: "Shorter draft" } },
    ],
  }),
  defineScenario(noteMachine, {
    name: "Cancel while saving",
    services: noteServices,
    steps: [
      { type: "event", event: { type: "EDIT", title: "Draft" } },
      { type: "event", event: { type: "SAVE" } },
      { type: "event", event: { type: "CANCEL" } },
    ],
  }),
]

export const editorScenarios = [
  defineScenario(editorMachine, {
    name: "Edit and save while online",
    steps: [
      { type: "event", event: { type: "EDIT" } },
      { type: "event", event: { type: "SAVE" } },
    ],
  }),
  defineScenario(editorMachine, {
    name: "Lose and regain the connection",
    steps: [
      { type: "event", event: { type: "DISCONNECT" } },
      { type: "event", event: { type: "RECONNECT" } },
    ],
  }),
  defineScenario(editorMachine, {
    name: "Panic resets both regions at once",
    steps: [
      { type: "event", event: { type: "EDIT" } },
      { type: "event", event: { type: "PANIC" } },
    ],
  }),
]

export const readerScenarios = [
  defineScenario(readerMachine, {
    name: "Shallow resume restores the editing branch",
    steps: [
      { type: "event", event: { type: "EDIT" } },
      { type: "event", event: { type: "PAUSE" } },
      { type: "event", event: { type: "RESUME" } },
    ],
  }),
  defineScenario(readerMachine, {
    name: "Deep resume restores the nested state",
    steps: [
      { type: "event", event: { type: "EDIT" } },
      { type: "event", event: { type: "NEXT" } },
      { type: "event", event: { type: "PAUSE" } },
      { type: "event", event: { type: "RESUME_DEEP" } },
    ],
  }),
  defineScenario(readerMachine, {
    name: "Restart ignores the history",
    steps: [
      { type: "event", event: { type: "EDIT" } },
      { type: "event", event: { type: "PAUSE" } },
      { type: "event", event: { type: "RESTART" } },
    ],
  }),
]
