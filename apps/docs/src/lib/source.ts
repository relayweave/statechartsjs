import { llms, loader } from "fumadocs-core/source"
import { defineDocs } from "fumadocs-mdx/macro"
import { docsRoute } from "./shared"

export const docs = defineDocs({
  dir: "content/docs",
  docs: {
    async: true,
    postprocess: { includeProcessedMarkdown: true },
  },
})

export const source = loader({
  source: docs.toFumadocsSource(),
  baseUrl: docsRoute,
})

export const docsLlms = llms(source, {
  renderPage: async (page) =>
    `# ${page.data.title} (${page.url})\n\n${await page.data.getText("processed")}`,
})

/** Serves `llms.txt`, `llms-full.txt` and per-page Markdown for agents. */
export async function serveLlms({ request }: { request: Request }) {
  return (
    (await docsLlms.serve(new URL(request.url).pathname)) ??
    new Response(null, { status: 404 })
  )
}
