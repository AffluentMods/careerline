// SPDX-License-Identifier: Apache-2.0
import { QueryClient } from "@tanstack/react-query";
import { ApiError, onUnauthenticated } from "./api";
import { statusKey } from "./auth";

/** Answers like "not found" won't change by asking again. A server that can't be reached might. */
export function shouldRetry(count: number, err: unknown): boolean {
  if (err instanceof ApiError && err.status >= 400 && err.status < 500) return false;
  return count < 2;
}

export function createQueryClient(): QueryClient {
  const qc = new QueryClient({
    defaultOptions: {
      // The server is often on the same network, so "offline" in the browser says little about it.
      queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: shouldRetry, networkMode: "always" },
      mutations: { networkMode: "always" },
    },
  });
  // Any request can find out that the session ended. Asking for the sign-in state again is what
  // moves the user to the sign-in page, and brings them back afterwards.
  onUnauthenticated(() => void qc.invalidateQueries({ queryKey: statusKey }));
  return qc;
}
