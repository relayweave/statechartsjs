import { readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * The printed output a Getting Started page shows for a file: the body of its
 * fenced block titled "Output of <file>", as lines.
 */
export function shownOutput(page: string, file: string): string[] {
  const source = readFileSync(
    join(import.meta.dirname, `../../content/docs/getting-started/${page}.mdx`),
    "utf8",
  )
  const block = new RegExp(
    `^\`\`\`text title="Output of ${file.replace(".", "\\.")}"\\n([\\s\\S]*?)\\n\`\`\`$`,
    "m",
  ).exec(source)

  if (!block?.[1]) throw new Error(`${page}.mdx shows no output of ${file}`)

  return block[1].split("\n")
}
