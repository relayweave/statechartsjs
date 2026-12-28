import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import GithubSlugger from "github-slugger"
import { expect, test } from "vitest"

const root = join(import.meta.dirname, "..")
const contentDir = join(root, "content/docs")

interface Page {
  file: string
  url: string
  source: string
  anchors: Set<string>
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)

    if (entry.isDirectory()) return walk(path)

    return entry.name.endsWith(".mdx") ? [path] : []
  })
}

/** Lines outside fenced code blocks, where links and headings live. */
function proseLines(source: string): string[] {
  let fenced = false

  return source.split("\n").filter((line) => {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced

      return false
    }

    return !fenced
  })
}

function headingAnchors(source: string): Set<string> {
  const slugger = new GithubSlugger()
  const anchors = new Set<string>()

  for (const line of proseLines(source)) {
    const heading = /^#{1,6}\s+(.+?)\s*$/.exec(line)

    if (heading?.[1]) {
      anchors.add(slugger.slug(heading[1].replaceAll(/`/g, "")))
    }
  }

  return anchors
}

const pages: Page[] = walk(contentDir).map((file) => {
  const slug = relative(contentDir, file)
    .replace(/\.mdx$/, "")
    .replace(/(^|\/)index$/, "")
  const source = readFileSync(file, "utf8")

  return {
    file: relative(root, file),
    url: slug ? `/docs/${slug}` : "/docs",
    source,
    anchors: headingAnchors(source),
  }
})
const byUrl = new Map(pages.map((page) => [page.url, page]))

function internalLinks(source: string): string[] {
  const prose = proseLines(source).join("\n")
  const links = [
    ...prose.matchAll(/\]\((\/docs[^)\s]*|#[^)\s]+)\)/g),
    ...prose.matchAll(/href=["{]+(\/docs[^"}]*|#[^"}]+)["}]+/g),
  ]

  return links.flatMap((match) => (match[1] ? [match[1]] : []))
}

function brokenLink(fromUrl: string, link: string): string | undefined {
  const [path = "", anchor] = link.split("#")
  const target = byUrl.get(path === "" ? fromUrl : path.replace(/\/$/, ""))

  if (!target) return `${link}: no page`

  if (anchor && !target.anchors.has(anchor))
    return `${link}: no heading #${anchor}`

  return undefined
}

test("content exists", () => {
  expect(pages.length).toBeGreaterThan(0)
})

test.each(pages.map((page) => [page.file, page] as const))(
  "%s links to existing pages and headings",
  (_file, page) => {
    const broken = internalLinks(page.source).flatMap(
      (link) => brokenLink(page.url, link) ?? [],
    )

    expect(broken).toEqual([])
  },
)

test.each(pages.map((page) => [page.file, page] as const))(
  "%s includes existing snippet regions",
  (_file, page) => {
    const missing: string[] = []

    for (const [, spec] of page.source.matchAll(
      /<include[^>]*>\s*([^<\s]+)\s*<\/include>/g,
    )) {
      const [path = "", region] = spec!.split("#")
      const file = join(root, path)

      if (!existsSync(file)) missing.push(`${spec}: no file`)
      else if (
        region &&
        !readFileSync(file, "utf8").includes(`#region ${region}`)
      )
        missing.push(`${spec}: no region`)
    }

    expect(missing).toEqual([])
  },
)

test("landing page links resolve", () => {
  const landing = readFileSync(join(root, "src/routes/index.tsx"), "utf8")
  const links = [
    ...landing.matchAll(/"(\/docs\/[^"$]*)"/g),
    ...landing.matchAll(/_splat:\s*"([^"]*)"/g),
  ].map((match) =>
    match[1]!.startsWith("/docs") ? match[1]! : `/docs/${match[1]}`,
  )
  const broken = links.flatMap((link) => brokenLink("/docs", link) ?? [])

  expect(links.length).toBeGreaterThan(0)
  expect(broken).toEqual([])
})
