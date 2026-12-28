import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared"
import { Logo } from "@/components/logo"
import { appName, repoUrl } from "./shared"

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <span className="flex items-center gap-2 font-semibold">
          <Logo />
          {appName}
        </span>
      ),
    },
    links: [{ text: "Explorer", url: "/explorer", external: true }],
    githubUrl: repoUrl,
  }
}
