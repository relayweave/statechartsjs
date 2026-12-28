import type { SortedResult } from "fumadocs-core/search"
import { expect, test } from "vitest"
import { rankResults, recordsPerPage } from "../src/lib/rank-search"

let next = 0
const record = (
  type: SortedResult["type"],
  url: string,
  content: string,
): SortedResult => ({ id: String(next++), type, url, content })
const page = (url: string, title: string) => record("page", url, title)

const urls = (results: SortedResult[]) =>
  results.filter((result) => result.type === "page").map((result) => result.url)

test("a page that has the searched word as a heading comes before a field table that repeats it", () => {
  const results = [
    page("/reference/graph-protocol", "Graph protocol"),
    record(
      "text",
      "/reference/graph-protocol#edge",
      "| guard | guard evidence |",
    ),
    page("/concepts/states-and-transitions", "States and transitions"),
    record(
      "text",
      "/concepts/states-and-transitions#guards",
      "A guard is a function",
    ),
    record("heading", "/concepts/states-and-transitions#guards", "Guards"),
  ]

  const ranked = rankResults("guard", results)

  expect(urls(ranked)).toEqual([
    "/concepts/states-and-transitions",
    "/reference/graph-protocol",
  ])
  expect(ranked[1]?.content).toBe("Guards")
})

test("a page titled with the query comes first, then exact headings, then headings that contain it", () => {
  const results = [
    page("/guides/check", "Check machines"),
    record("heading", "/guides/check#install-the-cli", "Install the CLI"),
    page("/getting-started/installation", "Installation"),
    page("/guides/react", "React"),
    record("heading", "/guides/react#install", "Install"),
  ]

  expect(urls(rankResults("install", results))).toEqual([
    "/getting-started/installation",
    "/guides/react",
    "/guides/check",
  ])
})

test("a query with several words needs every word in the title or heading", () => {
  const results = [
    page("/a", "Time and delays"),
    record("text", "/a#x", "settled snapshot snapshot snapshot"),
    page("/b", "Execution model"),
    record("heading", "/b#settled-snapshots", "Settled snapshots"),
  ]

  expect(urls(rankResults("settled snapshot", results))).toEqual(["/b", "/a"])
})

test("pages with no better match keep the engine's order and records are capped per page", () => {
  const crowded = [
    page("/a", "Alpha"),
    ...Array.from({ length: recordsPerPage + 4 }, (_, index) =>
      record("text", `/a#${index}`, "words"),
    ),
    page("/b", "Beta"),
  ]
  const ranked = rankResults("words", crowded)

  expect(urls(ranked)).toEqual(["/a", "/b"])
  expect(ranked).toHaveLength(1 + recordsPerPage + 1)
})
