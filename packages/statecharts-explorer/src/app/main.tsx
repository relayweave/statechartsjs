import { createRoot } from "react-dom/client"
import { createHttpExplorerSource, Explorer } from "../ui/index.js"
import "../ui/explorer.css"

const root = document.getElementById("root")

if (!root) throw new Error("Missing #root mount element.")

createRoot(root).render(<Explorer source={createHttpExplorerSource()} />)
