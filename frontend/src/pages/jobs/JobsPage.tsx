// SPDX-License-Identifier: Apache-2.0
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, NavLink, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ExternalIcon, GearIcon, PlusIcon } from "../../components/icons";
import { useToast } from "../../components/Toast";
import { Button, Field, FitBadge, FullPageLoader, Notice, SlideDrawer } from "../../components/ui";
import { useAiMutations, useAiSettings } from "../../lib/ai";
import { errorMessage } from "../../lib/api";
import {
  CLEARANCE_LABEL,
  MODE_LABEL,
  SHIFT_OPTIONS,
  signed,
  useDiscoveryMutations,
  usePosting,
  usePostings,
  type Posting,
  type View,
} from "../../lib/discovery";
import { webHref } from "../../lib/links";
import { formatDate, formatPay } from "../../lib/tracker";
import { EmployersTab } from "./EmployersTab";
import { FiltersTab } from "./FiltersTab";
import { PostingExtras } from "./PostingExtras";
import { SourcesTab } from "./SourcesTab";

const QUEUE_TABS: { slug: string; label: string; view: View }[] = [
  { slug: "matches", label: "Matches", view: "matches" },
  { slug: "saved", label: "Saved", view: "saved" },
  { slug: "filtered", label: "Filtered out", view: "filtered" },
  { slug: "closed", label: "Closed", view: "closed" },
  { slug: "dismissed", label: "Dismissed", view: "dismissed" },
];

const CONFIG_TABS: { slug: string; label: string }[] = [
  { slug: "sources", label: "Sources" },
  { slug: "filters", label: "Filters" },
  { slug: "employers", label: "Employer scoring" },
];

const ALL_SLUGS = new Set([...QUEUE_TABS.map((t) => t.slug), ...CONFIG_TABS.map((t) => t.slug)]);

export function JobsPage() {
  const { tab } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const [addManual, setAddManual] = useState(false);
  const addOpen = addManual || searchParams.get("add") === "1";
  const closeAdd = () => {
    setAddManual(false);
    if (searchParams.has("add")) {
      const next = new URLSearchParams(searchParams);
      next.delete("add");
      setSearchParams(next, { replace: true });
    }
  };
  const countsQuery = usePostings("matches");

  if (!tab || !ALL_SLUGS.has(tab)) return <Navigate to="/jobs/matches" replace />;
  const queueTab = QUEUE_TABS.find((t) => t.slug === tab);
  const isSetup = !queueTab;
  const counts = countsQuery.data?.counts;
  const matchItems = countsQuery.data?.items ?? [];

  const countFor = (view: View): number | undefined => {
    if (!counts) return undefined;
    return counts[view];
  };

  if (isSetup) {
    const setupSubtitle =
      tab === "sources"
        ? "Where CareerLine looks for openings. Official APIs, public feeds, and your own alert emails."
        : tab === "filters"
          ? "Jobs that don't pass move to Filtered out, with the reason. Nothing is deleted."
          : "Points added to each job's fit score. Every change is listed on the job.";

    return (
      <div className="page page-wide">
        <div style={{ marginBottom: 8 }}>
          <Link to="/jobs/matches" className="small">
            Back to matches
          </Link>
        </div>
        <header className="page-head">
          <h1>Search setup</h1>
          <p className="muted">{setupSubtitle}</p>
        </header>
        <nav className="tabs" aria-label="Search setup">
          {CONFIG_TABS.map((t) => (
            <NavLink key={t.slug} to={`/jobs/${t.slug}`} className="tab">
              {t.label}
            </NavLink>
          ))}
        </nav>
        {tab === "sources" ? <SourcesTab /> : null}
        {tab === "filters" ? <FiltersTab /> : null}
        {tab === "employers" ? <EmployersTab /> : null}
      </div>
    );
  }

  const strongCount = matchItems.filter((p) => p.score && p.score.score >= 80).length;
  const possibleCount = matchItems.filter((p) => p.score && p.score.score >= 60 && p.score.score < 80).length;
  let subtitle = "Postings from the sources you turn on, checked against your filters.";
  if (tab === "matches" && matchItems.length > 0) {
    const parts: string[] = [];
    if (strongCount) parts.push(`${strongCount} strong match${strongCount === 1 ? "" : "es"}`);
    if (possibleCount) parts.push(`${possibleCount} possible ${possibleCount === 1 ? "one" : "ones"} to look at`);
    if (parts.length) subtitle = `${parts.join(" and ")}.`;
  }

  return (
    <div className="jobs-page-shell">
      <div className="jobs-page-top">
        <header className="page-head-row" style={{ marginBottom: 14 }}>
          <div>
            <h1>Jobs</h1>
            <p className="muted">{subtitle}</p>
          </div>
          <Button variant="primary" onClick={() => setAddManual(true)}>
            <PlusIcon />
            Add a job
          </Button>
        </header>
        <div className="tabs-row-with-right">
          <nav className="tabs" aria-label="Job views">
            {QUEUE_TABS.map((t) => {
              const n = countFor(t.view);
              return (
                <NavLink key={t.slug} to={`/jobs/${t.slug}`} className="tab">
                  {t.label}
                  {n ? <span className="tab-count">{n}</span> : null}
                </NavLink>
              );
            })}
          </nav>
          <Link to="/jobs/sources" className="setup-link">
            <GearIcon />
            Search setup
          </Link>
        </div>
      </div>

      <PostingsView key={queueTab.view} view={queueTab.view} />

      <SlideDrawer
        open={addOpen}
        title="Add a job"
        subtitle="Paste the link or the whole posting. CareerLine works out which one it is."
        onClose={closeAdd}
      >
        <ImportForm onDone={closeAdd} />
      </SlideDrawer>
    </div>
  );
}

function isEditableTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

function PostingsView({ view }: { view: View }) {
  const postings = usePostings(view);
  const m = useDiscoveryMutations();
  const navigate = useNavigate();
  const toast = useToast();
  const [bulkBusy, setBulkBusy] = useState(false);
  const [q, setQ] = useState("");
  const [sortBy, setSortBy] = useState<"fit" | "newest" | "pay">("fit");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const items = postings.data?.items ?? [];
  const counts = postings.data?.counts;
  const needle = q.trim().toLowerCase();
  const filtered = needle
    ? items.filter((p) => `${p.title} ${p.company} ${p.location}`.toLowerCase().includes(needle))
    : items;
  const shown =
    sortBy === "fit"
      ? filtered
      : [...filtered].sort((a, b) => {
          if (sortBy === "newest") {
            return (b.posted_at ?? b.first_seen_at).localeCompare(a.posted_at ?? a.first_seen_at);
          }
          const annual = (p: Posting) => {
            const raw = p.pay_max_cents ?? p.pay_min_cents ?? 0;
            return p.pay_period === "hour" ? raw * 2080 : raw;
          };
          return annual(b) - annual(a);
        });

  const { mainItems, weakItems, ordered } = useMemo(() => {
    const isWeak = (p: Posting) => view === "matches" && p.status === "new" && p.score !== null && p.score.score < 40;
    const main = view === "matches" ? shown.filter((p) => !isWeak(p)) : shown;
    const weak = view === "matches" ? shown.filter(isWeak) : [];
    return { mainItems: main, weakItems: weak, ordered: [...main, ...weak] };
  }, [shown, view]);

  async function dismissLowFits() {
    if (!weakItems.length || bulkBusy) return;
    const ids = weakItems.map((p) => p.id);
    setBulkBusy(true);
    try {
      await Promise.all(ids.map((id) => m.setStatus.mutateAsync({ id, status: "dismissed" })));
      toast.push(`Dismissed ${ids.length} weak match${ids.length === 1 ? "" : "es"}`, {
        label: "Undo",
        onClick: () => {
          void Promise.all(ids.map((id) => m.setStatus.mutateAsync({ id, status: "new" })));
        },
      });
    } finally {
      setBulkBusy(false);
    }
  }
  const activeId = ordered.some((p) => p.id === selectedId) ? selectedId : (ordered[0]?.id ?? null);
  const activePosting = ordered.find((p) => p.id === activeId) ?? null;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || isEditableTarget(e.target) || !ordered.length) return;
      const idx = ordered.findIndex((p) => p.id === activeId);
      const cur = idx >= 0 ? ordered[idx] : null;
      if (e.key === "j") {
        e.preventDefault();
        const next = ordered[Math.min(ordered.length - 1, idx + 1)];
        if (next) setSelectedId(next.id);
      } else if (e.key === "k") {
        e.preventDefault();
        const prev = ordered[Math.max(0, idx - 1)];
        if (prev) setSelectedId(prev.id);
      } else if (e.key === "s" && cur && cur.status !== "tracked") {
        e.preventDefault();
        const nextStatus = cur.status === "saved" ? "new" : "saved";
        const prevStatus = cur.status;
        m.setStatus.mutate({ id: cur.id, status: nextStatus });
        toast.push(nextStatus === "saved" ? `Saved "${cur.title}"` : `Removed "${cur.title}" from Saved`, {
          label: "Undo",
          onClick: () => m.setStatus.mutate({ id: cur.id, status: prevStatus }),
        });
      } else if (e.key === "d" && cur && cur.status !== "tracked") {
        e.preventDefault();
        const nextStatus = cur.status === "dismissed" ? "new" : "dismissed";
        const prevStatus = cur.status;
        m.setStatus.mutate({ id: cur.id, status: nextStatus });
        toast.push(nextStatus === "dismissed" ? `Dismissed "${cur.title}"` : `Restored "${cur.title}"`, {
          label: "Undo",
          onClick: () => m.setStatus.mutate({ id: cur.id, status: prevStatus }),
        });
      } else if (e.key === "t" && cur && cur.status !== "tracked") {
        e.preventDefault();
        void m.track.mutateAsync(cur.id).then((tracked) => {
          toast.push(`Added "${cur.title}" to Tracker`);
          if (tracked.application_id) navigate(`/tracker/applications/${tracked.application_id}`);
        });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ordered, activeId, m, navigate, toast]);

  if (postings.isPending) return <FullPageLoader />;
  if (postings.isError) return <div className="page"><Notice>{errorMessage(postings.error)}</Notice></div>;

  if (ordered.length === 0) {
    return (
      <div className="page">
        <div className="empty">
          <p>
            {needle
              ? `No jobs match "${q.trim()}".`
              : view === "matches"
                ? counts?.all === 0
                  ? "No jobs yet. Add a source, or paste a job you found."
                  : "Nothing matches right now. Check Filtered out to see why."
                : view === "closed"
                  ? "No closed jobs. Saved and tracked jobs are checked once a day, and strong new matches every three days."
                  : "Nothing here."}
          </p>
          {!needle && view === "matches" && counts?.all === 0 ? (
            <Link className="btn btn-secondary btn-sm" to="/jobs/sources">
              Add a source
            </Link>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="jobs-split-flush">
      <div className="jobs-list-col">
        <div className="jobs-filter-bar">
          <input
            type="search"
            className="jobs-filter-input"
            aria-label="Filter matches"
            placeholder="Filter matches"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <label htmlFor="jobs-sort" className="sr-only">
            Sort postings
          </label>
          <select
            id="jobs-sort"
            className="jobs-sort-select"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as "fit" | "newest" | "pay")}
          >
            <option value="fit">Best fit</option>
            <option value="newest">Newest</option>
            <option value="pay">Highest pay</option>
          </select>
        </div>

        <ul className="jobs-flat-list">
          {mainItems.map((p) => (
            <PostingRow
              key={p.id}
              posting={p}
              selected={p.id === activeId}
              onSelect={() => setSelectedId(p.id)}
            />
          ))}
        </ul>

        {weakItems.length > 0 ? (
          <>
            <div className="jobs-weak-bar">
              <span className="muted small">
                {weakItems.length} weak match{weakItems.length === 1 ? "" : "es"}, under 40
              </span>
              <button
                type="button"
                className="link-btn small"
                disabled={bulkBusy}
                onClick={() => void dismissLowFits()}
              >
                {weakItems.length === 2 ? "Dismiss both" : "Dismiss all"}
              </button>
            </div>
            <ul className="jobs-flat-list">
              {weakItems.map((p) => (
                <PostingRow
                  key={p.id}
                  posting={p}
                  selected={p.id === activeId}
                  onSelect={() => setSelectedId(p.id)}
                />
              ))}
            </ul>
          </>
        ) : null}
      </div>

      {activePosting ? <PostingInspector id={activePosting.id} /> : null}
    </div>
  );
}

function PostingInspector({ id }: { id: string }) {
  const posting = usePosting(id);
  const m = useDiscoveryMutations();
  const ai = useAiMutations();
  const aiSettings = useAiSettings();
  const navigate = useNavigate();
  const toast = useToast();

  if (posting.isPending) {
    return (
      <aside className="jobs-detail-col" aria-label="Job details">
        <p className="muted small">Loading posting...</p>
      </aside>
    );
  }
  if (posting.isError) {
    return (
      <aside className="jobs-detail-col" aria-label="Job details">
        <Notice>{errorMessage(posting.error)}</Notice>
      </aside>
    );
  }

  const p = posting.data;
  const sd = p.score_detail;
  const aiOn = Boolean(aiSettings.data && aiSettings.data.provider !== "none");
  const reqCount = sd ? sd.matched.length + sd.gaps.length : 0;
  const payText = formatPay(p) || "No pay posted";
  const targetText =
    p.filter.pay_vs_target === "above"
      ? "Above your target"
      : p.filter.pay_vs_target === "within"
        ? "Around your target"
        : p.filter.pay_vs_target === "below"
          ? "Below your target"
          : "-";
  const modeLabel = p.work_mode ? MODE_LABEL[p.work_mode] : "";
  const whereText =
    p.location && modeLabel && p.location.trim().toLowerCase() === modeLabel.toLowerCase()
      ? p.location.trim()
      : [p.location.trim(), modeLabel].filter(Boolean).join(", ") || "Not stated";

  return (
    <aside className="jobs-detail-col" aria-label="Job details">
      <div className="jobs-detail-top">
        <div className="row" style={{ alignItems: "flex-start", gap: 14, flex: 1 }}>
          <ScoreBadge score={p.score} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2 style={{ fontSize: 22 }}>{p.title}</h2>
            <p className="muted small" style={{ marginTop: 2 }}>
              {[p.company, p.posted_at ? `posted ${formatDate(p.posted_at.slice(0, 10))}` : ""].filter(Boolean).join(", ")}
            </p>
          </div>
        </div>
        <div className="row">
          <Link to={`/jobs/postings/${p.id}`} className="btn btn-ghost btn-sm">
            Full page
          </Link>
          {p.url ? (
            <a
              className="icon-btn"
              href={webHref(p.url)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open original posting"
              title="Open original posting"
            >
              <ExternalIcon />
            </a>
          ) : null}
        </div>
      </div>

      <div className="row" style={{ marginTop: 18 }}>
        {p.application_id ? (
          <Button onClick={() => navigate(`/tracker/applications/${p.application_id}`)}>Open in tracker</Button>
        ) : (
          <Button
            busy={m.track.isPending}
            onClick={async () => {
              const t = await m.track.mutateAsync(p.id);
              toast.push(`Added "${p.title}" to Tracker`);
              if (t.application_id) navigate(`/tracker/applications/${t.application_id}`);
            }}
          >
            Track this job
          </Button>
        )}
        {p.status !== "tracked" ? (
          <>
            <Button
              variant="secondary"
              onClick={() => {
                const prev: "new" | "saved" | "dismissed" = p.status === "tracked" ? "new" : p.status;
                const next = prev === "saved" ? "new" : "saved";
                m.setStatus.mutate({ id: p.id, status: next });
                toast.push(next === "saved" ? `Saved "${p.title}"` : `Unsaved "${p.title}"`, {
                  label: "Undo",
                  onClick: () => m.setStatus.mutate({ id: p.id, status: prev }),
                });
              }}
            >
              {p.status === "saved" ? "Unsave" : "Save"}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                const prev: "new" | "saved" | "dismissed" = p.status === "tracked" ? "new" : p.status;
                const next = prev === "dismissed" ? "new" : "dismissed";
                m.setStatus.mutate({ id: p.id, status: next });
                toast.push(next === "dismissed" ? `Dismissed "${p.title}"` : `Restored "${p.title}"`, {
                  label: "Undo",
                  onClick: () => m.setStatus.mutate({ id: p.id, status: prev }),
                });
              }}
            >
              {p.status === "dismissed" ? "Restore" : "Dismiss"}
            </Button>
          </>
        ) : null}
      </div>

      <div className="jobs-meta-strip">
        <div>
          <div className="muted small">Pay</div>
          <div className="meta-val">{payText}</div>
        </div>
        <div>
          <div className="muted small">Against your target</div>
          <div className="meta-val">{targetText}</div>
        </div>
        <div>
          <div className="muted small">Where</div>
          <div className="meta-val">{whereText}</div>
        </div>
      </div>

      <PostingLabels labels={p.labels} />
      <FreshnessNote posting={p} />

      {!p.filter.passed ? (
        <div style={{ marginTop: 14 }}>
          <Notice tone="info">
            <strong>Filtered out:</strong> {p.filter.reasons.join(" ")}
          </Notice>
        </div>
      ) : null}

      {sd ? (
        <section className="jobs-detail-sec">
          <div className="row-between">
            <h3>Why it fits</h3>
            <div className="row">
              {aiOn ? (
                <Button
                  variant="ghost"
                  size="sm"
                  busy={ai.score.isPending && ai.score.variables?.method === "ai"}
                  onClick={() => ai.score.mutate({ postingId: p.id, method: "ai" })}
                >
                  {sd.method === "ai" ? "Rescore with AI" : "Score with AI"}
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="sm"
                busy={ai.score.isPending && ai.score.variables?.method === "rules"}
                onClick={() => ai.score.mutate({ postingId: p.id, method: "rules" })}
              >
                Score again
              </Button>
            </div>
          </div>
          {reqCount === 1 ? (
            <p className="muted small" style={{ marginTop: 4 }}>
              Only 1 requirement was found in this posting, so read it yourself too.
            </p>
          ) : null}
          {sd.summary ? <p className="small" style={{ marginTop: 6 }}>{sd.summary}</p> : null}

          {sd.matched.length > 0 ? (
            <div className="proof-grid" style={{ marginTop: 14 }}>
              <div className="muted small">They ask for</div>
              <div />
              <div className="muted small">Your proof</div>
              {sd.matched.map((item, i) => (
                <div key={i} className="proof-row">
                  <div>{item.requirement}</div>
                  <div className="proof-line" aria-hidden="true" />
                  <div>{item.evidence.length ? item.evidence.join("; ") : "Matched in verified vault"}</div>
                </div>
              ))}
            </div>
          ) : null}

          {sd.gaps.length > 0 ? (
            <div style={{ marginTop: 14 }}>
              <div className="muted small" style={{ marginBottom: 6 }}>Gaps</div>
              <ul className="reason-list gap small">
                {sd.gaps.map((g, i) => (
                  <li key={i}>{g}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {sd.red_flags.length > 0 ? (
            <div style={{ marginTop: 14 }}>
              <div className="muted small" style={{ marginBottom: 6 }}>Red flags</div>
              <ul className="reason-list flag small">
                {sd.red_flags.map((g, i) => (
                  <li key={i}>{g}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="jobs-detail-sec">
        <h3>Description</h3>
        <pre className="plain-text posting-description" style={{ marginTop: 8 }}>
          {p.description || "No description was provided."}
        </pre>
      </section>

      <section className="jobs-detail-sec">
        <PostingExtras posting={p} />
      </section>
    </aside>
  );
}

/** "Fit 72, +10 public employer, -3 stretch" */
export function scoreSummary(score: NonNullable<Posting["score"]>): string {
  const parts = [`${score.method === "ai" ? "AI" : "Keyword"} fit ${score.base ?? score.score}`];
  for (const a of score.adjustments ?? []) parts.push(`${signed(a.points)} ${a.label}`);
  return `${parts.join(", ")}${score.stale ? " (your vault changed since)" : ""}`;
}

export function ScoreBadge({ score }: { score: Posting["score"] }) {
  if (!score) return null;
  return (
    <FitBadge
      score={score.score}
      title={scoreSummary(score)}
      ariaLabel={`Fit score ${score.score} out of 100`}
    />
  );
}

export function PayVsTarget({ value }: { value: Posting["filter"]["pay_vs_target"] }) {
  if (!value) return null;
  const label = { above: "Above your target", within: "Around your target", below: "Below your target" }[value];
  return <span className={`badge ${value === "below" ? "badge-warn" : "badge-ok"}`}>{label}</span>;
}

/** What the last freshness check found, for jobs that are closed or couldn't be checked. */
export function FreshnessNote({ posting: p }: { posting: Posting }) {
  if (p.freshness === "closed") {
    return (
      <p className="small text-danger" style={{ marginTop: 6 }}>
        Looks closed{p.closed_at ? ` (checked ${formatDate(p.closed_at.slice(0, 10))})` : ""}. {p.closed_reason}
      </p>
    );
  }
  if (p.freshness === "unverified") {
    return (
      <p className="muted small" style={{ marginTop: 6 }}>
        Not checked: this site doesn&apos;t allow automated checks. Last seen by a source or alert email{" "}
        {formatDate(p.last_seen_at.slice(0, 10))}.
      </p>
    );
  }
  return null;
}

/** What was found about the posting: employer type, contract, years asked... */
export function PostingLabels({ labels }: { labels: Posting["labels"] | undefined }) {
  if (!labels?.length) return null;
  return (
    <ul className="label-list" aria-label="About this job" style={{ marginTop: 10 }}>
      {labels.map((l) => (
        <li key={l.key} className={`badge${l.tone === "good" ? " badge-ok" : l.tone === "warn" ? " badge-warn" : ""}`} title={l.why || undefined}>
          {l.text}
        </li>
      ))}
    </ul>
  );
}

export function postingFacts(p: Posting): string[] {
  const mode = p.work_mode ? (MODE_LABEL[p.work_mode] ?? "") : "";
  const loc = p.location.trim();
  const skipMode = Boolean(mode && loc && loc.toLowerCase() === mode.toLowerCase());
  return [
    p.company,
    loc,
    skipMode ? "" : mode,
    formatPay(p),
    p.shifts.length ? SHIFT_OPTIONS.filter((s) => p.shifts.includes(s.value)).map((s) => s.label).join(", ") + " shift" : "",
    p.clearance ? `${CLEARANCE_LABEL[p.clearance] ?? p.clearance} clearance` : "",
  ].filter((x): x is string => Boolean(x));
}

function PostingRow({
  posting: p,
  selected,
  onSelect,
}: {
  posting: Posting;
  selected: boolean;
  onSelect: () => void;
}) {
  const mode = p.work_mode ? (MODE_LABEL[p.work_mode] ?? "") : "";
  const loc = p.location.trim();
  const where = loc && mode && loc.toLowerCase() !== mode.toLowerCase() ? `${loc}, ${mode.toLowerCase()}` : loc || mode;
  const pay = formatPay(p) || "No pay posted";

  return (
    <li
      className={`jobs-flat-row${selected ? " is-selected" : ""}${!p.filter.passed ? " is-filtered" : ""}`}
      onClick={onSelect}
    >
      <ScoreBadge score={p.score} />
      <div className="jobs-flat-text">
        <Link
          to={`/jobs/postings/${p.id}`}
          className="jobs-flat-title"
          onClick={(e) => {
            if (window.innerWidth > 1080 && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
              e.preventDefault();
              onSelect();
            }
          }}
        >
          {p.title}
        </Link>
        <div className="small">{p.company}</div>
        <div className="muted small">
          {where}
          {p.closes_on ? ` · closes ${formatDate(p.closes_on)}` : ""}
        </div>
        <div className="muted small">{pay}</div>
        {p.filter.reasons.length ? <p className="small text-danger">{p.filter.reasons.join(" ")}</p> : null}
        <FreshnessNote posting={p} />
      </div>
    </li>
  );
}

function ImportForm({ onDone }: { onDone: () => void }) {
  const m = useDiscoveryMutations();
  const navigate = useNavigate();
  const [raw, setRaw] = useState("");
  const [title, setTitle] = useState("");
  const [company, setCompany] = useState("");
  const [location, setLocation] = useState("");

  const trimmed = raw.trim();
  const looksLikeUrl = /^https?:\/\/\S+$/i.test(trimmed);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!trimmed) return;
    try {
      const posting = await m.importPosting.mutateAsync(
        looksLikeUrl
          ? { url: trimmed }
          : {
              text: trimmed,
              title: title.trim() || (trimmed.split("\n")[0] ?? "").slice(0, 120),
              company: company.trim(),
              location: location.trim(),
              url: "",
            },
      );
      onDone();
      navigate(`/jobs/postings/${posting.id}`);
    } catch {
      // shown below
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      <div className="field">
        <label htmlFor="add-job-input">Link or posting text</label>
        <textarea
          id="add-job-input"
          required
          rows={9}
          maxLength={50_000}
          placeholder="https://example.com/careers/data-analyst"
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
        />
        <span className="field-hint">
          LinkedIn and Indeed don&apos;t allow reading their pages. For those, paste the text.
        </span>
      </div>

      {trimmed && !looksLikeUrl ? (
        <div className="stack-sm">
          <Field label="Job title (optional)" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
          <div className="form-grid">
            <Field label="Company (optional)" maxLength={200} value={company} onChange={(e) => setCompany(e.target.value)} />
            <Field label="Location (optional)" maxLength={200} value={location} onChange={(e) => setLocation(e.target.value)} />
          </div>
        </div>
      ) : null}

      {m.importPosting.error ? <Notice>{errorMessage(m.importPosting.error)}</Notice> : null}
      <div className="row">
        <Button type="submit" busy={m.importPosting.isPending}>
          Add job
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
