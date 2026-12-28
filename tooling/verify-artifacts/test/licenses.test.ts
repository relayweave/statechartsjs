import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const root = new URL("../../../", import.meta.url)
const legalFiles = ["LICENSE", "NOTICE"] as const

const publishedPackages = readdirSync(new URL("packages/", root), {
  withFileTypes: true,
})
  .filter((entry) => entry.isDirectory())
  .map((entry) => join("packages", entry.name))
  .filter((dir) => {
    const manifest = JSON.parse(
      readFileSync(new URL(join(dir, "package.json"), root), "utf8"),
    ) as { private?: boolean }

    return manifest.private !== true
  })

describe("published package legal files", () => {
  it("finds the published packages", () => {
    expect(publishedPackages.length).toBeGreaterThan(0)
  })

  it.each(
    publishedPackages.flatMap((dir) => legalFiles.map((file) => [dir, file])),
  )("%s ships the root %s verbatim", (dir, file) => {
    const shipped = readFileSync(new URL(join(dir, file), root), "utf8")

    expect(shipped).toBe(readFileSync(new URL(file, root), "utf8"))
  })
})
