/** Simulated latency of the browser-local save; resolves after `ms` or rejects on abort. */
export function saveDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(resolve, ms)

    signal?.addEventListener(
      "abort",
      () => {
        window.clearTimeout(timer)
        reject(new DOMException("Save cancelled", "AbortError"))
      },
      { once: true },
    )
  })
}
