// SPDX-License-Identifier: Apache-2.0
import { useCallback, useSyncExternalStore } from "react";

/** Follows a media query. `fallback` is the answer where there is no screen to ask. */
function useMedia(query: string, fallback: boolean): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const mq = window.matchMedia?.(query);
      mq?.addEventListener("change", onChange);
      return () => mq?.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia?.(query).matches ?? fallback);
}

/** True when there's room for a list with its details beside it. */
export function useWide(): boolean {
  return useMedia("(min-width: 1081px)", true);
}

/** True where the bottom navigation is shown. The number matches the stylesheets. */
export function usePhone(): boolean {
  return useMedia("(max-width: 860px)", false);
}
