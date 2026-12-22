// SPDX-License-Identifier: Apache-2.0
/** Search analytics from the tracker. Mirrors backend/careerline/insights. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { localToday } from "./tracker";

export interface FunnelStep {
  stage: "applied" | "screening" | "interviewing" | "offer" | "accepted";
  count: number;
  rate_from_previous: number | null;
  rate_from_applied: number | null;
}

export interface SourceRow {
  source: string;
  applied: number;
  responded: number;
  positive: number;
  offers: number;
  response_rate: number | null;
  median_days_to_response: number | null;
}

export interface Insights {
  days: number | null;
  today: string;
  totals: {
    tracked: number;
    applied: number;
    responded: number;
    positive: number;
    interviews: number;
    offers: number;
    rejected: number;
    withdrawn: number;
    awaiting: number;
    quiet: number;
  };
  response_rate: number | null;
  positive_rate: number | null;
  median_days_to_response: number | null;
  measured_responses: number;
  funnel: FunnelStep[];
  sources: SourceRow[];
  weekly: { week_start: string; applied: number }[];
  response_times: { bucket: string; count: number }[];
  quiet_days: number;
}

export const RANGES = [
  { value: "", label: "All time" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
  { value: "365", label: "Last 12 months" },
];

export function useInsights(days: string) {
  const q = new URLSearchParams({ today: localToday(), ...(days ? { days } : {}) }).toString();
  return useQuery({
    queryKey: ["insights", days],
    queryFn: () => api<Insights>(`/insights?${q}`),
    // Refetching keeps the previous render on screen (no layout jump).
    placeholderData: keepPreviousData,
  });
}

export function percent(rate: number | null): string {
  return rate === null ? "" : `${Math.round(rate * 100)}%`;
}

export function days(n: number | null): string {
  if (n === null) return "No replies yet";
  const rounded = Math.round(n * 10) / 10;
  return `${rounded} day${rounded === 1 ? "" : "s"}`;
}

const BEFORE: Record<FunnelStep["stage"], string> = {
  applied: "",
  screening: "before the first screen",
  interviewing: "before an interview",
  offer: "before an offer",
  accepted: "at the offer",
};

/** "6 of 9 applications got a reply. Most stop before the first screen." */
export function insightSentence(d: Pick<Insights, "totals" | "funnel">): string {
  const { applied, responded } = d.totals;
  const replies = `${responded} of ${applied} application${applied === 1 ? "" : "s"} got a reply.`;
  const drops = d.funnel.slice(1).map((s, i) => ({ stage: s.stage, lost: d.funnel[i]!.count - s.count }));
  const worst = drops.reduce((a, b) => (b.lost > a.lost ? b : a), { stage: "applied" as FunnelStep["stage"], lost: 0 });
  // With one or two applications there's no pattern to point at.
  if (applied < 3 || !worst.lost) return replies;
  return `${replies} ${worst.lost > applied / 2 ? "Most stop" : "The biggest drop is"} ${BEFORE[worst.stage]}.`;
}

/** Which source answers most, with a warning while the numbers are small. */
export function sourceSentence(sources: SourceRow[]): string {
  const best = [...sources]
    .filter((s) => s.responded > 0)
    .sort((a, b) => (b.response_rate ?? 0) - (a.response_rate ?? 0) || b.applied - a.applied)[0];
  if (!best) return "No source has answered yet.";
  const line = `${best.source} answered most often: ${best.responded} of ${best.applied}.`;
  return best.applied < 10 ? `${line} That's a small number, so don't read much into it.` : line;
}

/** "Oct 5" from "2026-10-05", without time-zone shifts. */
export function shortDate(iso: string): string {
  const [y = 1970, m = 1, d = 1] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** A clean axis maximum and ticks for small counts: 0..max in 1, 2, 5, 10... steps. */
export function niceTicks(max: number, target = 4): number[] {
  if (max <= 0) return [0, 1];
  const rough = max / target;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= rough) ?? 10 * pow;
  const top = Math.ceil(max / Math.max(step, 1)) * Math.max(step, 1);
  const out: number[] = [];
  for (let v = 0; v <= top; v += Math.max(step, 1)) out.push(v);
  return out;
}
