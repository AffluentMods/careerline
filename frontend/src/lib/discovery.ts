// SPDX-License-Identifier: Apache-2.0
/** Discovery client: job sources, postings, filters. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

export interface FieldSpec {
  name: string;
  label: string;
  required?: boolean;
  hint?: string;
  type?: "text" | "number" | "checkbox" | "select" | "multiselect";
  options?: string[];
  secret?: boolean;
  /** Prefilled for a new source. */
  default?: string | number | boolean;
}

export type AdapterGroup = "inbox" | "search" | "remote" | "company" | "community";

export interface Adapter {
  kind: string;
  label: string;
  description: string;
  terms_url: string;
  config_fields: FieldSpec[];
  secret_fields: FieldSpec[];
  group: AdapterGroup;
  min_interval_hours: number;
  how_to: string;
}

export const ADAPTER_GROUPS: { group: AdapterGroup; title: string; blurb: string }[] = [
  {
    group: "inbox",
    title: "LinkedIn, Indeed & co. (via your alert emails)",
    blurb: "The big sites don't allow scraping, but they email you matching jobs. CareerLine reads those emails.",
  },
  { group: "search", title: "Job search engines", blurb: "Keyword and location search across many sites." },
  { group: "remote", title: "Remote job boards", blurb: "Remote-only boards, filtered by your keywords. No key needed." },
  { group: "company", title: "Specific companies", blurb: "Every opening at a company you want to work for. No key needed." },
  { group: "community", title: "Community", blurb: "Jobs posted directly by founders and hiring managers." },
];

export interface Source {
  id: string;
  kind: string;
  label: string;
  name: string;
  enabled: boolean;
  interval_hours: number;
  config: Record<string, unknown>;
  has_secret: boolean;
  last_run_at: string | null;
  next_run_at: string | null;
  last_status: "never" | "ok" | "error";
  last_error: string;
  last_found: number;
  last_new: number;
  pending: boolean;
}

export interface FilterResult {
  passed: boolean;
  reasons: string[];
  preferred: boolean;
  pay_vs_target: "above" | "within" | "below" | null;
  distance_miles: number | null;
}

/** A change to the fit score from the employer's sector or the posting's details. */
export interface Adjustment {
  key: string;
  points: number;
  label: string;
}

export interface Score {
  /** The fit score with adjustments: what's shown and used for alerts. */
  score: number;
  method: "rules" | "ai";
  summary: string;
  stale: boolean;
  /** The fit score alone. */
  base: number | null;
  adjustments: Adjustment[];
}

export type Sector = "public" | "regulated" | "big_tech" | "private" | "staffing_agency";

/** Something found about the posting: its employer's sector, contract, years asked... */
export interface PostingLabel {
  key: string;
  text: string;
  tone: "good" | "neutral" | "warn";
  why: string;
}

export interface Posting {
  id: string;
  title: string;
  company: string;
  location: string;
  work_mode: "onsite" | "hybrid" | "remote" | null;
  pay_min_cents: number | null;
  pay_max_cents: number | null;
  pay_period: "hour" | "year" | null;
  currency: string;
  shifts: string[];
  clearance: string | null;
  employment_type: string;
  url: string;
  posted_at: string | null;
  closes_on: string | null;
  first_seen_at: string;
  last_seen_at: string;
  status: "new" | "saved" | "dismissed" | "tracked";
  application_id: string | null;
  /** Last freshness check: null (not checked yet), open, closed, or unverified (robots.txt). */
  freshness: "open" | "closed" | "unverified" | null;
  checked_at: string | null;
  closed_at: string | null;
  closed_reason: string;
  sources: string[];
  filter: FilterResult;
  score: Score | null;
  sector: Sector;
  labels: PostingLabel[];
}

export interface ScoreItem {
  requirement: string;
  evidence: string[];
}

export interface ScoreDetail {
  score: number;
  method: "rules" | "ai";
  model: string;
  summary: string;
  matched: ScoreItem[];
  gaps: string[];
  red_flags: string[];
  stale: boolean;
  scored_at: string;
  base_score: number;
  adjustments: Adjustment[];
}

export interface PostingDetail extends Posting {
  description: string;
  sightings: { source_label: string; url: string; seen_at: string }[];
  score_detail: ScoreDetail | null;
}

export type View = "matches" | "filtered" | "saved" | "closed" | "dismissed" | "all";

export interface PostingList {
  items: Posting[];
  counts: Record<View, number>;
}

export interface Filters {
  locations: string[];
  home_lat: number | null;
  home_lon: number | null;
  radius_miles: number | null;
  remote_ok: boolean;
  hybrid_ok: boolean;
  onsite_ok: boolean;
  min_hourly_cents: number | null;
  target_hourly_cents: number | null;
  hide_unpaid_postings: boolean;
  shifts_wanted: string[];
  shifts_excluded: string[];
  exclude_keywords: string[];
  require_keywords: string[];
  clearance_held: "none" | "public_trust" | "secret" | "top_secret";
  preferred_companies: string[];
  blocked_companies: string[];
}

export const SHIFT_OPTIONS: { value: string; label: string }[] = [
  { value: "day", label: "Day" },
  { value: "early", label: "Early" },
  { value: "evening", label: "Evening / swing" },
  { value: "night", label: "Night / overnight" },
  { value: "weekend", label: "Weekends" },
  { value: "rotating", label: "Rotating" },
  { value: "on_call", label: "On-call" },
];

export const CLEARANCE_LABEL: Record<string, string> = {
  none: "None",
  public_trust: "Public Trust",
  secret: "Secret",
  top_secret: "Top Secret",
};

export const MODE_LABEL: Record<string, string> = { remote: "Remote", hybrid: "Hybrid", onsite: "On-site" };

/** "a, b ,, c" -> ["a", "b", "c"] (deduplicated, case-insensitive). */
export function splitList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\n]/)) {
    const t = part.trim();
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
  }
  return out;
}

export function scoreTone(score: number): "high" | "mid" | "low" {
  return score >= 75 ? "high" : score >= 50 ? "mid" : "low";
}

export const discoveryKeys = {
  all: ["discovery"] as const,
  adapters: ["discovery", "adapters"] as const,
  sources: ["discovery", "sources"] as const,
  postings: (view: View) => ["discovery", "postings", view] as const,
  posting: (id: string) => ["discovery", "posting", id] as const,
  filters: ["discovery", "filters"] as const,
  scoring: ["discovery", "scoring"] as const,
};

export const SECTORS: { value: Sector; label: string; hint: string }[] = [
  { value: "public", label: "Public employer", hint: "City, county, state, federal, schools, transit, ports." },
  { value: "regulated", label: "Regulated employer", hint: "Hospitals, utilities, banks and credit unions, aerospace." },
  { value: "big_tech", label: "Big tech", hint: "Microsoft, Amazon, Google and the like." },
  { value: "private", label: "Private company", hint: "Everything else." },
  { value: "staffing_agency", label: "Staffing agency", hint: "Shown as \"Contract via agency\"." },
];

export type WeightKey = Sector | "contract" | "stretch" | "equivalent" | "eligible_list";

export const DETAIL_WEIGHTS: { value: WeightKey; label: string; hint: string }[] = [
  { value: "contract", label: "Contract or temporary", hint: "Contract, contract-to-hire, temporary, limited duration." },
  { value: "stretch", label: "Stretch (5+ years asked)", hint: "The posting requires five or more years of experience." },
  { value: "equivalent", label: "Or equivalent experience", hint: "Experience can stand in for the degree." },
  { value: "eligible_list", label: "Eligible list", hint: "Government hiring from a ranked list of applicants." },
];

export interface EmployerEntry {
  name: string;
  sector: Sector;
}

export interface Scoring {
  weights: Record<WeightKey, number>;
  defaults: Record<WeightKey, number>;
  employers: EmployerEntry[];
  /** True while the list is only a suggestion from your preferred companies. */
  seeded: boolean;
  builtin_count: number;
}

export interface SectorGuess {
  sector: Sector;
  source: "yours" | "built_in" | "name" | "description" | "default";
  why: string;
}

export function sectorLabel(s: Sector): string {
  return SECTORS.find((x) => x.value === s)?.label ?? s;
}

/** "+10" / "-5" */
export function signed(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0";
}

export function useScoring() {
  return useQuery({ queryKey: discoveryKeys.scoring, queryFn: () => api<Scoring>("/discovery/scoring") });
}

export function useAdapters() {
  return useQuery({ queryKey: discoveryKeys.adapters, queryFn: () => api<Adapter[]>("/discovery/adapters"), staleTime: 3_600_000 });
}

export function useSources() {
  return useQuery({
    queryKey: discoveryKeys.sources,
    queryFn: () => api<Source[]>("/discovery/sources"),
    // Poll while a fetch is queued or running.
    refetchInterval: (q) => (q.state.data?.some((s) => s.pending) ? 3000 : false),
  });
}

export function usePostings(view: View) {
  return useQuery({ queryKey: discoveryKeys.postings(view), queryFn: () => api<PostingList>(`/discovery/postings?view=${view}`) });
}

export function usePosting(id: string) {
  return useQuery({ queryKey: discoveryKeys.posting(id), queryFn: () => api<PostingDetail>(`/discovery/postings/${id}`) });
}

export function useFilters() {
  return useQuery({ queryKey: discoveryKeys.filters, queryFn: () => api<Filters>("/discovery/filters") });
}

export function useDiscoveryMutations() {
  const qc = useQueryClient();
  const onSuccess = () => {
    void qc.invalidateQueries({ queryKey: discoveryKeys.all });
    void qc.invalidateQueries({ queryKey: ["tracker"] });
  };
  return {
    createSource: useMutation({
      mutationFn: (body: Partial<Source> & { kind: string; name: string; secret?: Record<string, unknown> | null }) =>
        api<Source>("/discovery/sources", { method: "POST", body }),
      onSuccess,
    }),
    updateSource: useMutation({
      mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
        api<Source>(`/discovery/sources/${id}`, { method: "PATCH", body }),
      onSuccess,
    }),
    deleteSource: useMutation({
      mutationFn: (id: string) => api<void>(`/discovery/sources/${id}`, { method: "DELETE" }),
      onSuccess,
    }),
    runSource: useMutation({
      mutationFn: (id: string) => api<Source>(`/discovery/sources/${id}/run`, { method: "POST" }),
      onSuccess,
    }),
    setStatus: useMutation({
      mutationFn: ({ id, status }: { id: string; status: "new" | "saved" | "dismissed" }) =>
        api<PostingDetail>(`/discovery/postings/${id}`, { method: "PATCH", body: { status } }),
      onSuccess,
    }),
    track: useMutation({
      mutationFn: (id: string) => api<PostingDetail>(`/discovery/postings/${id}/track`, { method: "POST" }),
      onSuccess,
    }),
    deletePosting: useMutation({
      mutationFn: (id: string) => api<void>(`/discovery/postings/${id}`, { method: "DELETE" }),
      onSuccess,
    }),
    importPosting: useMutation({
      mutationFn: (body: { url?: string; text?: string; title?: string; company?: string; location?: string }) =>
        api<PostingDetail>("/discovery/import", { method: "POST", body }),
      onSuccess,
    }),
    saveScoring: useMutation({
      mutationFn: (body: { weights: Record<WeightKey, number>; employers: EmployerEntry[] }) =>
        api<Scoring>("/discovery/scoring", { method: "PUT", body }),
      onSuccess,
    }),
    classify: useMutation({
      mutationFn: (name: string) => api<SectorGuess>("/discovery/scoring/classify", { method: "POST", body: { name } }),
    }),
    saveFilters: useMutation({
      mutationFn: (body: Filters) => api<Filters>("/discovery/filters", { method: "PUT", body }),
      onSuccess,
    }),
  };
}
