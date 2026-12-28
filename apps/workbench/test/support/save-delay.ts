type PendingDelay = {
  readonly resolve: () => void
  readonly reject: (cause: unknown) => void
}

const pending = new Set<PendingDelay>()

/** Test replacement for `saveDelay`: a save finishes only when the test releases it. */
export function saveDelay(_ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const entry: PendingDelay = { resolve, reject }

    pending.add(entry)
    signal?.addEventListener(
      "abort",
      () => {
        pending.delete(entry)
        reject(new DOMException("Save cancelled", "AbortError"))
      },
      { once: true },
    )
  })
}

export function pendingSaveCount(): number {
  return pending.size
}

/** Completes every save still waiting on its simulated latency. */
export function releaseSaves(): void {
  const released = [...pending]

  pending.clear()

  for (const entry of released) entry.resolve()
}

export function resetSaveDelays(): void {
  pending.clear()
}
