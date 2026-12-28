import { fromPromise } from "@relayweave/statecharts"
import { defineCheck, serviceCases } from "@relayweave/statecharts/verification"
import type { Receipt, SaveCommand } from "./api-contract.js"
import { sameCommand } from "./api-contract.js"
import { createSaveMachine } from "./save-machine.js"

const save = fromPromise<Receipt, SaveCommand>(() => {
  throw new Error("Verification must replace the real provider")
})
const machine = createSaveMachine(save)

export default defineCheck(machine, {
  name: "HTTP review/save lifecycle",
  events: [
    { type: "EDIT", title: "Release", email: "dev@example.com" },
    { type: "REVIEW" },
    { type: "SAVE", operationId: "verification-1" },
    { type: "RETRY" },
    { type: "NAVIGATE" },
  ],
  services: [
    serviceCases(save, {
      resolve: [
        {
          operationId: "verification-1",
          title: "Release",
          email: "dev@example.com",
          receipt: "saved-1",
        },
      ],
      reject: ["Service unavailable"],
    }),
  ],
  invariants: {
    "Saving owns the reviewed command": (snapshot) =>
      !snapshot.matches("saving") ||
      (snapshot.context.command !== null &&
        snapshot.context.command.title === snapshot.context.title &&
        snapshot.context.command.email === snapshot.context.email),
    "Saved receipts match their command": (snapshot) =>
      !snapshot.matches("saved") ||
      (snapshot.context.command !== null &&
        snapshot.context.receipt !== null &&
        sameCommand(snapshot.context.command, snapshot.context.receipt)),
    "Navigation cannot accept a late receipt": (snapshot) =>
      !snapshot.matches("away") || snapshot.context.receipt === null,
  },
  bounds: { depth: 5, executions: 10_000 },
})
