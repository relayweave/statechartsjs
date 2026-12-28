/** Two states joined by a transition: the site mark. */
export function Logo({ className = "size-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden className={className}>
      <rect
        x="2"
        y="4"
        width="8"
        height="8"
        rx="2.5"
        className="fill-rw-accent"
      />
      <rect
        x="14"
        y="12"
        width="8"
        height="8"
        rx="2.5"
        className="stroke-rw-accent"
        strokeWidth="1.75"
      />
      <path
        d="M10 8h3.5a2.5 2.5 0 0 1 2.5 2.5V12"
        className="stroke-fd-foreground"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  )
}
