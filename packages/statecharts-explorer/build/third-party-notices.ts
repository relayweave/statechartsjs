import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import type { Plugin } from "vite"

/** Greedy prefix: the innermost `node_modules/<name>` or `node_modules/@scope/<name>` directory; skips the `\0` of virtual module ids. */
const PACKAGE_DIR = /^\0?(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//
const NOTICE_FILE = /^(?:licen[cs]e|copying|notice)(?:[.-].*)?$/i
const SEPARATOR = `\n\n${"=".repeat(80)}\n\n`

interface Manifest {
  name: string
  version: string
  license?: string
  homepage?: string
  repository?: string | { url?: string }
}

function sourceOf(manifest: Manifest): string {
  const repository =
    typeof manifest.repository === "string"
      ? manifest.repository
      : manifest.repository?.url

  if (repository) {
    return repository.replace(/^git\+/, "").replace(/\.git$/, "")
  }

  return (
    manifest.homepage ??
    `https://www.npmjs.com/package/${manifest.name}/v/${manifest.version}`
  )
}

function noticeFor(
  dir: string,
  licenseFiles: Readonly<Record<string, string>>,
): { name: string; text: string } {
  const manifest = JSON.parse(
    readFileSync(join(dir, "package.json"), "utf8"),
  ) as Manifest
  const shipped = readdirSync(dir)
    .filter((file) => NOTICE_FILE.test(file))
    .toSorted()
    .map((file) => join(dir, file))
  const supplied = licenseFiles[manifest.name]
  const files = shipped.length > 0 || !supplied ? shipped : [supplied]

  if (files.length === 0) {
    throw new Error(
      `${manifest.name}@${manifest.version} is bundled but ships no license file in ${dir}; add its upstream license to licenseFiles`,
    )
  }

  const notices = files.map((file) => readFileSync(file, "utf8").trim())

  return {
    name: `${manifest.name}@${manifest.version}`,
    text: [
      `${manifest.name} ${manifest.version}`,
      `License: ${manifest.license ?? "see text below"}`,
      `Source: ${sourceOf(manifest)}`,
      "",
      notices.join("\n\n"),
    ].join("\n"),
  }
}

/**
 * Emits the license texts of every installed package whose code or assets
 * reach the bundle, so redistributed builds carry the notices their licenses
 * require. A package that ships no license file must have its upstream license
 * supplied in `licenseFiles` (package name to file path), or the build fails.
 */
export function thirdPartyNotices({
  fileName = "THIRD_PARTY_NOTICES.txt",
  licenseFiles = {},
}: {
  readonly fileName?: string
  readonly licenseFiles?: Readonly<Record<string, string>>
} = {}): Plugin {
  let root = ""

  return {
    name: "relayweave:third-party-notices",
    apply: "build",
    configResolved(config) {
      root = config.root
    },
    generateBundle(_options, bundle) {
      const dirs = new Set<string>()

      for (const output of Object.values(bundle)) {
        const sources =
          output.type === "chunk"
            ? Object.keys(output.modules)
            : output.originalFileNames.map((file) => resolve(root, file))

        for (const source of sources) {
          const dir = PACKAGE_DIR.exec(source.replaceAll("\\", "/"))?.[1]

          if (dir) dirs.add(dir)
        }
      }

      const notices = [...dirs]
        .map((dir) => noticeFor(dir, licenseFiles))
        .toSorted((a, b) => a.name.localeCompare(b.name))

      this.emitFile({
        type: "asset",
        fileName,
        source: `${[
          "This application bundles the following third-party software.",
          ...notices.map((notice) => notice.text),
        ].join(SEPARATOR)}\n`,
      })
    },
  }
}
