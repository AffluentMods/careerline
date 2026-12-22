// SPDX-License-Identifier: Apache-2.0
/** Several resumes, letters or question lists for one job, shown as the newest with the older ones under it. */

export interface Versions<T> {
  key: string;
  latest: T;
  /** Newest first. */
  older: T[];
}

export function groupVersions<T extends { created_at: string }>(
  items: readonly T[],
  keyOf: (item: T) => string,
): Versions<T>[] {
  const groups = new Map<string, T[]>();
  for (const item of [...items].sort((a, b) => b.created_at.localeCompare(a.created_at))) {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups].map(([key, [latest, ...older]]) => ({ key, latest: latest!, older }));
}

/** What says that two of them belong to the same job. */
export function jobKey(x: {
  posting_id: string | null;
  application_id: string | null;
  target_title: string;
  target_company: string;
}): string {
  return x.posting_id ?? x.application_id ?? `${x.target_title}|${x.target_company}`.toLowerCase();
}
