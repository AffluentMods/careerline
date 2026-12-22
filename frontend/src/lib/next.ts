// SPDX-License-Identifier: Apache-2.0
/** Where to go after signing in: back to the page the user was on. */

/** A path on this site, or "/" for anything that could lead elsewhere. */
export function safeNext(raw: string | null | undefined): string {
  // Control characters and backslashes are how "/\evil.example" style addresses get past a check.
  if (!raw || !raw.startsWith("/") || /[\\\p{Cc}]/u.test(raw)) return "/";
  try {
    const url = new URL(raw, window.location.origin);
    if (url.origin !== window.location.origin) return "/";
    const path = url.pathname + url.search + url.hash;
    if (path.startsWith("//") || /^\/(login|setup|register|api)(\/|$)/.test(url.pathname)) return "/";
    return path;
  } catch {
    return "/";
  }
}

/** The address of a sign-in page that remembers where to go next. */
export function withNext(page: string, next: string): string {
  const safe = safeNext(next);
  return safe === "/" ? page : `${page}?next=${encodeURIComponent(safe)}`;
}
