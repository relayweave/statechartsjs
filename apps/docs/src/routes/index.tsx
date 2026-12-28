import { createFileRoute, Link } from "@tanstack/react-router"
import { HomeLayout } from "fumadocs-ui/layouts/home"
import {
  ArrowRight,
  Atom,
  Database,
  Eye,
  GitBranch,
  ShieldCheck,
  Timer,
} from "lucide-react"
import type { ReactNode } from "react"
import { ExplorerFrame } from "@/components/explorer-frame"
import { MachineDemo } from "@/components/machine-demo"
import { baseOptions } from "@/lib/layout.shared"
import { repoUrl } from "@/lib/shared"
import { reviewMachine } from "@snippets/getting-started/quickstart/review"

export const Route = createFileRoute("/")({ component: Home })

const FEATURES = [
  {
    icon: GitBranch,
    title: "Every state, declared",
    body: "Nested and parallel states, guards and history replace scattered booleans. Impossible combinations can't be represented.",
    href: "/docs/concepts/states-and-transitions",
  },
  {
    icon: ShieldCheck,
    title: "Typed end to end",
    body: "Event payloads, context, service input and output are inferred from one setup call. Sending a malformed event is a type error.",
    href: "/docs/guides/typing-machines",
  },
  {
    icon: Timer,
    title: "Effects with an owner",
    body: "Promises, streams and timers are scoped to the state that started them, cancelled on exit, and their late results ignored.",
    href: "/docs/concepts/services-and-effects",
  },
  {
    icon: Database,
    title: "Resume after a reload",
    body: "Versioned checkpoints restore an actor mid-flow. Pending work restarts only with your explicit approval.",
    href: "/docs/concepts/persistence",
  },
  {
    icon: Eye,
    title: "See the whole machine",
    body: "The explorer draws the graph, a representative route to each ending, what can knock it off course, and which transitions your scenarios cover.",
    href: "/docs/guides/explore-machines",
  },
  {
    icon: Atom,
    title: "Zero dependencies",
    body: "A small ESM core that runs in browsers and Node. React and TanStack Query bindings are separate, optional packages.",
    href: "/docs/getting-started/installation",
  },
]

const PACKAGES = [
  ["@relayweave/statecharts", "Machines, actors, services, checkpoints"],
  ["@relayweave/statecharts-react", "Owned actors and selectors for React"],
  ["@relayweave/statecharts-query", "Services backed by your QueryClient"],
  ["@relayweave/statecharts-cli", "statecharts check and visualize"],
  ["@relayweave/statecharts-explorer", "The path and scenario explorer"],
] as const

function Home() {
  return (
    <HomeLayout {...baseOptions()}>
      <main className="flex-1">
        <Hero />
        <section className="mx-auto max-w-6xl px-6 pb-20">
          <SectionLabel>Try it</SectionLabel>
          <h2 className="mt-3 max-w-2xl text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
            A review workflow, running live.
          </h2>
          <p className="mt-3 max-w-2xl text-fd-muted-foreground">
            Buttons enable only when the current state handles the event. Submit
            stays disabled until the draft has a title.
          </p>
          <MachineDemo
            machine={reviewMachine}
            events={[
              { type: "EDIT", title: "Statecharts 101" },
              { type: "SUBMIT" },
              { type: "APPROVE" },
              { type: "REJECT" },
            ]}
          />
        </section>
        <section className="mx-auto max-w-6xl px-6 pb-20">
          <SectionLabel>See the whole machine</SectionLabel>
          <h2 className="mt-3 max-w-2xl text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
            The explorer, on the same machine.
          </h2>
          <p className="mt-3 max-w-2xl text-fd-muted-foreground">
            A representative route to each ending, the guards it depends on,
            transition coverage, and recorded scenarios replayed on the graph.
            This is what{" "}
            <code className="font-mono text-sm">statecharts visualize</code>{" "}
            serves for your own project.
          </p>
          <ExplorerFrame machine="review" />
        </section>
        <Features />
        <Packages />
        <CallToAction />
      </main>
    </HomeLayout>
  )
}

function Hero() {
  return (
    <section className="mx-auto max-w-6xl px-6 pt-20 pb-16 md:pt-28">
      <div className="mx-auto max-w-3xl text-center">
        <span className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs text-fd-muted-foreground">
          <span className="size-1.5 rounded-full bg-rw-accent" />
          TypeScript · zero runtime dependencies · Apache-2.0
        </span>
        <h1 className="mt-6 text-4xl leading-[1.05] font-semibold tracking-tight text-balance sm:text-5xl md:text-6xl">
          Application logic you can <span className="text-rw-accent">
            see
          </span>{" "}
          and <span className="text-rw-accent">trust</span>.
        </h1>
        <p className="mx-auto mt-6 max-w-xl text-lg leading-relaxed text-pretty text-fd-muted-foreground">
          Relayweave Statecharts models workflows as typed statecharts: every
          state declared, every side effect owned, and the graph visible before
          it ships.
        </p>
        <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Link
            to="/docs/$"
            params={{ _splat: "getting-started/quickstart" }}
            className="group flex items-center gap-2 rounded-lg bg-fd-primary px-5 py-3 text-sm font-medium text-fd-primary-foreground transition-opacity hover:opacity-90"
          >
            Quickstart
            <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
          </Link>
          <code className="rounded-lg border bg-fd-card px-4 py-3 font-mono text-sm">
            <span className="text-fd-muted-foreground select-none">$ </span>
            pnpm add @relayweave/statecharts
          </code>
        </div>
      </div>
    </section>
  )
}

function Features() {
  return (
    <section className="mx-auto max-w-6xl px-6 py-20">
      <SectionLabel>Why statecharts</SectionLabel>
      <h2 className="mt-3 max-w-2xl text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
        Fewer flags, fewer races, fewer &ldquo;how did it get here?&rdquo; bugs.
      </h2>
      <div className="mt-12 grid gap-px overflow-hidden rounded-2xl border bg-fd-border sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map((feature) => (
          <Link
            key={feature.title}
            to={feature.href}
            className="group flex flex-col gap-3 bg-fd-background p-6 transition-colors hover:bg-fd-card"
          >
            <feature.icon className="size-5 text-rw-accent" />
            <h3 className="text-[15px] font-medium">{feature.title}</h3>
            <p className="text-sm leading-relaxed text-fd-muted-foreground">
              {feature.body}
            </p>
          </Link>
        ))}
      </div>
    </section>
  )
}

function Packages() {
  return (
    <section className="mx-auto max-w-6xl px-6 py-20">
      <SectionLabel>Packages</SectionLabel>
      <h2 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">
        Start with the core. Add the rest when you need it.
      </h2>
      <ul className="mt-10 divide-y rounded-2xl border">
        {PACKAGES.map(([name, summary]) => (
          <li
            key={name}
            className="flex flex-col gap-1 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <code className="font-mono text-sm">{name}</code>
            <span className="text-sm text-fd-muted-foreground">{summary}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function CallToAction() {
  return (
    <section className="mx-auto max-w-6xl px-6 py-20">
      <div className="rounded-3xl border bg-fd-card px-8 py-16 text-center">
        <h2 className="mx-auto max-w-xl text-3xl font-semibold tracking-tight text-balance">
          Model your next workflow as a statechart.
        </h2>
        <p className="mx-auto mt-4 max-w-md text-fd-muted-foreground">
          The quickstart takes five minutes. The concepts take an afternoon.
        </p>
        <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Link
            to="/docs/$"
            params={{ _splat: "getting-started/quickstart" }}
            className="rounded-lg bg-fd-primary px-5 py-3 text-sm font-medium text-fd-primary-foreground hover:opacity-90"
          >
            Get started
          </Link>
          <a
            href={repoUrl}
            className="rounded-lg border px-5 py-3 text-sm font-medium hover:bg-fd-accent"
          >
            View on GitHub
          </a>
        </div>
      </div>
    </section>
  )
}

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2 font-mono text-xs tracking-wider text-rw-accent uppercase">
      <span className="h-px w-6 bg-rw-accent/50" />
      {children}
    </span>
  )
}
