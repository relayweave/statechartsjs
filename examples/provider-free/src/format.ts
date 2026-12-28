/** One terminal line for a settled snapshot: state, title and receipt. */
export function describeSnapshot(snapshot: {
  value: unknown
  context: { title: string; receipt: string }
}): string {
  const { title, receipt } = snapshot.context

  return [
    String(snapshot.value).padEnd(8),
    `title ${JSON.stringify(title)}`.padEnd(24),
    `receipt ${receipt === "" ? "none" : receipt}`,
  ].join(" ")
}
