// SPDX-License-Identifier: Apache-2.0
import { useEffect } from "react";
import { errorMessage } from "../lib/api";
import { Button } from "./ui";

/** The very first thing failed to load. Keeps trying, so the page comes back with the server. */
export function ServerDown({ query }: { query: { error: unknown; isFetching: boolean; refetch: () => unknown } }) {
  const { refetch } = query;
  useEffect(() => {
    const timer = window.setInterval(() => void refetch(), 10_000);
    return () => window.clearInterval(timer);
  }, [refetch]);
  return (
    <div className="full-center">
      <div className="load-error" role="alert">
        <h1>CareerLine isn&apos;t answering</h1>
        <p className="muted">{errorMessage(query.error)}</p>
        <Button busy={query.isFetching} onClick={() => void refetch()}>
          Try again
        </Button>
      </div>
    </div>
  );
}
