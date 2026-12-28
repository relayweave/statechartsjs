import type { ExplorerMachine } from "./types.js"

function identifier(value: string): string {
  const name = value.replace(/[^A-Za-z0-9_$]/g, "_")

  return /^[A-Za-z_$]/.test(name) ? name : `_${name}`
}

export function scenarioStub(machine: ExplorerMachine, pathId: string): string {
  const path = machine.analysis.paths.find((item) => item.id === pathId)

  if (!path) throw new RangeError(`Unknown path: ${pathId}`)
  const edges = new Map(machine.graph.edges.map((edge) => [edge.id, edge]))
  const steps: string[] = []
  const comments: string[] = []
  const sources = new Map<string, string>()
  let serviceIndex = 0

  for (const edgeId of path.edgeIds) {
    const edge = edges.get(edgeId)!

    if (edge.guard) comments.push(`  // Condition: guard ${edge.guard}`)

    if (edge.kind === "after")
      steps.push(
        `    { type: "timer", delay: ${typeof edge.delay === "number" ? edge.delay : 0} },`,
      )
    else if (edge.invocationId) {
      const operation = edge.kind === "error" ? "reject" : "resolve"
      const invocation = machine.graph.nodes
        .flatMap((node) => node.invokes)
        .find((item) => item.id === edge.invocationId)
      const source = invocation?.src ?? edge.invocationId

      sources.set(source, identifier(source))
      steps.push(
        `    { type: "${operation}", service: ${serviceIndex++}, outcome: 0 },`,
      )
      comments.push(
        `  // Condition: add a ${operation} example for service ${source}.`,
      )
    } else if (edge.kind === "event" && !edge.event.startsWith("relayweave.")) {
      steps.push(
        `    { type: "event", event: { type: ${JSON.stringify(edge.event)} } },`,
      )
      comments.push(
        `  // Condition: fill in any payload required by ${edge.event}.`,
      )
    } else
      comments.push(
        `  // Condition: ${edge.kind === "done" ? "completion" : edge.event}`,
      )
  }

  const machineName = identifier(machine.graph.id)
  const fileName = machine.entry.file.split("/").at(-1)!.replace(/\.ts$/, ".js")
  const namedImports = [...new Set([machineName, ...sources.values()])]
  const importLine = `import { ${namedImports.join(", ")} } from "./${fileName}"`
  const serviceEntries = [...sources.values()].map(
    (name, index) => `const service${index} = serviceCases(${name}, {})`,
  )
  const serviceOption = serviceEntries.length
    ? `  services: [${serviceEntries.map((_, index) => `service${index}`).join(", ")}],`
    : ""
  const conditions = [
    ...new Set([
      ...comments,
      ...path.conditions.map(
        (condition) => `  // Condition: ${condition.kind} ${condition.text}`,
      ),
    ]),
  ]
  const edgeList = steps.length
    ? steps.join("\n")
    : "    // No determinable external steps."

  return [
    `import { defineScenario, serviceCases } from "@relayweave/statecharts/verification"`,
    importLine,
    "void serviceCases",
    "",
    ...serviceEntries,
    ...(serviceEntries.length ? [""] : []),
    `// Target ending: ${path.endingLabel}.`,
    `export default defineScenario(${machineName}, {`,
    `  name: ${JSON.stringify(path.name)},`,
    ...(serviceOption ? [serviceOption] : []),
    `  steps: [`,
    edgeList,
    `  ],`,
    `})`,
    ...conditions,
    "",
  ].join("\n")
}
