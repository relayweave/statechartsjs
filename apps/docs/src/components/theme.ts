import { useSyncExternalStore } from "react"

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange)

  observer.observe(document.documentElement, { attributeFilter: ["class"] })

  return () => observer.disconnect()
}

/** The site theme, following the `dark` class on `<html>`. Client-only. */
export function useSiteTheme(): "dark" | "light" {
  return useSyncExternalStore(
    subscribe,
    () =>
      document.documentElement.classList.contains("dark") ? "dark" : "light",
    () => "light",
  )
}

const noopSubscribe = () => () => {}

/** `false` on the server and during hydration, `true` afterwards in the browser. */
export function useIsClient(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  )
}
