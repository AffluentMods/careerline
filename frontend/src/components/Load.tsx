// SPDX-License-Identifier: Apache-2.0
/** What a page shows while data loads, when it can't be loaded, and when only a refresh failed. */
import { errorMessage } from "../lib/api";
import { Button } from "./ui";

export function LoadError({ error, onRetry, title }: { error: unknown; onRetry: () => unknown; title?: string }) {
  return (
    <div className="notice notice-error load-failed" role="alert">
      <span className="grow">
        {title ? <strong>{title} </strong> : null}
        {errorMessage(error)}
      </span>
      <Button type="button" variant="secondary" size="sm" onClick={() => void onRetry()}>
        Try again
      </Button>
    </div>
  );
}

interface QueryLike {
  isError: boolean;
  data: unknown;
  isFetching: boolean;
  refetch: () => unknown;
}

/** A refresh failed, but what was loaded before is still here. Forms on the page keep what was typed. */
export function StaleNotice({ query }: { query: QueryLike | QueryLike[] }) {
  const failed = (Array.isArray(query) ? query : [query]).filter((q) => q.isError && q.data !== undefined);
  if (!failed.length) return null;
  return (
    <div className="notice notice-info load-failed" role="status">
      <span className="grow">Couldn&apos;t refresh. This is what was loaded before.</span>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        busy={failed.some((q) => q.isFetching)}
        onClick={() => failed.forEach((q) => void q.refetch())}
      >
        Try again
      </Button>
    </div>
  );
}

/** Grey lines where a list will be. */
export function Placeholder({ rows = 3, label = "Loading" }: { rows?: number; label?: string }) {
  return (
    <div className="placeholder" role="status">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} className="placeholder-row" aria-hidden="true" />
      ))}
    </div>
  );
}
