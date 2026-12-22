// SPDX-License-Identifier: Apache-2.0

/** "Good evening, Riley" */
export function greeting(displayName: string | undefined, now: Date = new Date()): string {
  const hour = now.getHours();
  const part = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const first = displayName?.trim().split(/\s+/)[0] ?? "";
  return first ? `${part}, ${first}` : part;
}
