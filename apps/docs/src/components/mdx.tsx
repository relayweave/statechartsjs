import { Step, Steps } from "fumadocs-ui/components/steps"
import { Tab, Tabs } from "fumadocs-ui/components/tabs"
import defaultMdxComponents from "fumadocs-ui/mdx"
import type { MDXComponents } from "mdx/types"
import { ExplorerFrame } from "@/components/explorer-frame"
import { MachineDemo } from "@/components/machine-demo"
import { MachineDiagram } from "@/components/machine-diagram"
import { Mermaid } from "@/components/mermaid"

export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    ExplorerFrame,
    MachineDemo,
    MachineDiagram,
    Mermaid,
    Step,
    Steps,
    Tab,
    Tabs,
    ...components,
  } satisfies MDXComponents
}

export const useMDXComponents = getMDXComponents

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>
}
