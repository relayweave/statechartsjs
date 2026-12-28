import "@relayweave/statecharts-explorer/ui/styles.css"
import explorerPackage from "@relayweave/statecharts-explorer/package.json" with { type: "json" }
import { createRoot } from "react-dom/client"
import { Workbench } from "./Workbench.js"

const root = document.getElementById("root")

if (!root) throw new Error("Missing #root mount element.")

createRoot(root).render(<Workbench version={explorerPackage.version} />)
