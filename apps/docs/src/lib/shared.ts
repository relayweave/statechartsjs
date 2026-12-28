import { createGetUrl } from "fumadocs-core/source"

export const appName = "Relayweave Statecharts"
export const docsRoute = "/docs"
export const docsImageRoute = "/og/docs"

export const gitConfig = {
  user: "relayweave",
  repo: "statechartsjs",
  branch: "main",
  contentDir: "apps/docs/content/docs",
}

export const repoUrl = `https://github.com/${gitConfig.user}/${gitConfig.repo}`

const getImageUrl = createGetUrl(docsImageRoute)

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
  const segments = [...page.slugs, "image.webp"]

  return { segments, url: getImageUrl(segments, page.locale) }
}
