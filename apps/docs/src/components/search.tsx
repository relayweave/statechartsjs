import { experimental_useSearch as useSearch } from "fumadocs-core/search/client"
import { staticClient } from "fumadocs-core/search/client/orama-static"
import {
  SearchDialog,
  SearchDialogClose,
  SearchDialogContent,
  SearchDialogHeader,
  SearchDialogIcon,
  SearchDialogInput,
  SearchDialogList,
  SearchDialogOverlay,
  type SharedProps,
} from "fumadocs-ui/components/dialog/search"
import { rankResults } from "@/lib/rank-search"

// Ask the engine for more than the dialog shows: a heading that matches the
// query can score below long table rows, so `rankResults` needs every match to
// move it ahead. The dialog shows the first `shownResults` after ranking.
const client = staticClient({
  search: { limit: 500, groupBy: { properties: ["page_id"], maxResult: 30 } },
})
const shownResults = 60

const run = async (query: string) =>
  rankResults(query, await client.search(query)).slice(0, shownResults)

/** Searches the prerendered index in the browser; the site has no server. */
export default function StaticSearchDialog(props: SharedProps) {
  const search = useSearch(run)

  return (
    <SearchDialog {...search} {...props}>
      <SearchDialogOverlay />
      <SearchDialogContent>
        <SearchDialogHeader>
          <SearchDialogIcon />
          <SearchDialogInput />
          <SearchDialogClose />
        </SearchDialogHeader>
        <SearchDialogList />
      </SearchDialogContent>
    </SearchDialog>
  )
}
