import type { SortedResult } from "fumadocs-core/search"

/** Records kept per page once headings that match the query move first. */
export const recordsPerPage = 8

const words = (text: string): string[] =>
  text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/** A word matches a query term when one starts with the other: guard, guards. */
const matches = (word: string, term: string): boolean =>
  word.length >= 3 && (word.startsWith(term) || term.startsWith(word))

const coversEveryTerm = (text: string, terms: string[]): boolean => {
  const own = words(text)

  return terms.every((term) => own.some((word) => matches(word, term)))
}

/** The heading is the query itself, give or take a plural: "Guards" for "guard". */
const isExactly = (text: string, terms: string[]): boolean => {
  const own = words(text)

  return (
    own.length === terms.length &&
    terms.every((term, index) => matches(own[index] ?? "", term))
  )
}

interface Block {
  page: SortedResult
  hits: SortedResult[]
}

/** 0 is the best tier. Pages tie within a tier by their order from the engine. */
function tierOf({ page, hits }: Block, terms: string[]): number {
  if (coversEveryTerm(page.content, terms)) return 0

  const headings = hits.filter((hit) => hit.type === "heading")

  if (headings.some((hit) => isExactly(hit.content, terms))) return 1

  if (headings.some((hit) => coversEveryTerm(hit.content, terms))) return 2

  return 3
}

/**
 * Reorders full-text results so a page whose title or heading is what you
 * typed comes before pages that only repeat the word often, such as a field
 * table. The engine returns each page followed by its matching records.
 */
export function rankResults(
  query: string,
  results: SortedResult[],
): SortedResult[] {
  const terms = words(query)
  const blocks: Block[] = []

  for (const result of results) {
    if (result.type === "page") blocks.push({ page: result, hits: [] })
    else blocks.at(-1)?.hits.push(result)
  }

  if (terms.length === 0) return results

  return blocks
    .map((block, index) => ({ block, index, tier: tierOf(block, terms) }))
    .toSorted((a, b) => a.tier - b.tier || a.index - b.index)
    .flatMap(({ block: { page, hits } }) => {
      const headingFirst = hits.toSorted(
        (a, b) =>
          Number(!(a.type === "heading" && isExactly(a.content, terms))) -
          Number(!(b.type === "heading" && isExactly(b.content, terms))),
      )

      return [page, ...headingFirst.slice(0, recordsPerPage)]
    })
}
