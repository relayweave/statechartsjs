import { Explorer } from "@relayweave/statecharts-explorer/ui"
import "@relayweave/statecharts-explorer/ui/styles.css"
import { createDocsExplorerSource } from "../../explorer/catalog"

const source = createDocsExplorerSource()

/** The real explorer over the documentation's machines and scenarios. */
export default function DocsExplorer() {
  return <Explorer source={source} />
}
