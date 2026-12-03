// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState, type FormEvent } from "react";
import { Link, NavLink, Navigate, useNavigate, useParams } from "react-router-dom";
import { ExternalIcon } from "../../components/icons";
import { useToast } from "../../components/Toast";
import { Button, Field, FullPageLoader, Notice, TextAreaField } from "../../components/ui";
import { useAiMutations, useAiSettings } from "../../lib/ai";
import { errorMessage } from "../../lib/api";
import {
  CLEARANCE_LABEL,
  MODE_LABEL,
  scoreTone,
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
  { slug: "employers", label: "Employers" },
];

const ALL_SLUGS = new Set([...QUEUE_TABS.map((t) => t.slug), ...CONFIG_TABS.map((t) => t.slug)]);

export function JobsPage() {
  const { tab } = useParams();
  const countsQuery = usePostings("matches");
  if (!tab || !ALL_SLUGS.has(tab)) return <Navigate to="/jobs/matches" replace />;
  const queueTab = QUEUE_TABS.find((t) => t.slug === tab);
  const counts = countsQuery.data?.counts;

  const countFor = (view: View): number | undefined => {
    if (!counts) return undefined;
    return counts[view];
  };

  return (
    <div className="page page-wide">
      <header className="page-head">
        <h1>Jobs</h1>
        <p className="muted">Postings from the sources you turn on, de-duplicated and checked against your filters.</p>
      </header>
      <nav className="tabs" aria-label="Job views">
        {QUEUE_TABS.map((t) => {
          const n = countFor(t.view);
          return (
            <NavLink key={t.slug} to={`/jobs/${t.slug}`} className="tab">
              {t.label}
              {n ? <span className="tab-count tab-count-muted">{n}</span> : null}
            </NavLink>
          );
        })}
        <span className="tabs-divider" aria-hidden="true" />
        {CONFIG_TABS.map((t) => (
          <NavLink key={t.slug} to={`/jobs/${t.slug}`} className="tab">
            {t.label}
          </NavLink>
        ))}
      </nav>
      {queueTab ? <PostingsView key={queueTab.view} view={queueTab.view} /> : null}
      {tab === "sources" ? <SourcesTab /> : null}
      {tab === "filters" ? <FiltersTab /> : null}
      {tab === "employers" ? <EmployersTab /> : null}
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
  const [importing, setImporting] = useState(false);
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
  const lowFits =
    view === "matches" ? shown.filter((p) => p.status === "new" && p.score !== null && p.score.score < 40) : [];

  async function dismissLowFits() {
    if (!lowFits.length || bulkBusy) return;
    const ids = lowFits.map((p) => p.id);
    setBulkBusy(true);
    try {
      await Promise.all(ids.map((id) => m.setStatus.mutateAsync({ id, status: "dismissed" })));
      toast.push(`Dismissed ${ids.length} low-fit job${ids.length === 1 ? "" : "s"}`, {
        label: "Undo",
        onClick: () => {
          void Promise.all(ids.map((id) => m.setStatus.mutateAsync({ id, status: "new" })));
        },
      });
    } finally {
      setBulkBusy(false);
    }
  }

  const activeId = shown.some((p) => p.id === selectedId) ? selectedId : (shown[0]?.id ?? null);
  const activePosting = shown.find((p) => p.id === activeId) ?? null;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || isEditableTarget(e.target) || !shown.length) return;
      const idx = shown.findIndex((p) => p.id === activeId);
      const cur = idx >= 0 ? shown[idx] : null;
      if (e.key === "j") {
        e.preventDefault();
        const next = shown[Math.min(shown.length - 1, idx + 1)];
        if (next) setSelectedId(next.id);
      } else if (e.key === "k") {
        e.preventDefault();
        const prev = shown[Math.max(0, idx - 1)];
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
  }, [shown, activeId, m, navigate, toast]);

  if (postings.isPending) return <FullPageLoader />;
  if (postings.isError) return <Notice>{errorMessage(postings.error)}</Notice>;

  return (
    <section className="stack" aria-label="Postings">
      <div className="row-between tab-toolbar">
        <div className="row" style={{ flex: 1, minWidth: 220 }}>
          {items.length > 0 ? (
            <>
              <input
                type="search"
                className="jobs-search"
                style={{ maxWidth: 320 }}
                aria-label="Search these jobs"
                placeholder={`Filter ${items.length} posting${items.length === 1 ? "" : "s"} by title, company, or location...`}
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <label htmlFor="jobs-sort" className="sr-only">
                Sort postings
              </label>
              <select
                id="jobs-sort"
                className="jobs-search"
                style={{ width: "auto", minWidth: 132 }}
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as "fit" | "newest" | "pay")}
              >
                <option value="fit">Sort: Best fit</option>
                <option value="newest">Sort: Newest</option>
                <option value="pay">Sort: Highest pay</option>
              </select>
            </>
          ) : (
            <p className="muted small">
              {counts?.matches ?? 0} matching · {counts?.saved ?? 0} saved
            </p>
          )}
        </div>
        <div className="row">
          {lowFits.length > 0 ? (
            <Button
              variant="secondary"
              size="sm"
              busy={bulkBusy}
              title="Dismiss all visible matches with a fit score under 40"
              onClick={() => void dismissLowFits()}
            >
              Dismiss &lt; 40 ({lowFits.length})
            </Button>
          ) : null}
          {!importing ? (
            <Button size="sm" onClick={() => setImporting(true)}>
              Add a job
            </Button>
          ) : null}
        </div>
      </div>

      {importing ? <ImportForm onDone={() => setImporting(false)} /> : null}

      {shown.length === 0 ? (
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
      ) : (
        <div className="jobs-split">
          <div className="jobs-list-pane">
            <ul className="posting-list">
              {shown.map((p) => (
                <PostingCard
                  key={p.id}
                  posting={p}
                  selected={p.id === activeId}
                  onSelect={() => setSelectedId(p.id)}
                />
              ))}
            </ul>
            <div className="jobs-shortcuts" aria-hidden="true">
              <span>
                <kbd className="kbd">j</kbd>
                <kbd className="kbd">k</kbd> move
              </span>
              <span>
                <kbd className="kbd">s</kbd> save
              </span>
              <span>
                <kbd className="kbd">d</kbd> dismiss
              </span>
              <span>
                <kbd className="kbd">t</kbd> track
              </span>
            </div>
          </div>

          {activePosting ? <PostingInspector id={activePosting.id} /> : null}
        </div>
      )}
    </section>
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
      <aside className="jobs-detail-pane" aria-label="Job details">
        <p className="muted small">Loading posting...</p>
      </aside>
    );
  }
  if (posting.isError) {
    return (
      <aside className="jobs-detail-pane" aria-label="Job details">
        <Notice>{errorMessage(posting.error)}</Notice>
      </aside>
    );
  }

  const p = posting.data;
  const sd = p.score_detail;
  const aiOn = Boolean(aiSettings.data && aiSettings.data.provider !== "none");

  return (
    <aside className="jobs-detail-pane" aria-label="Job details">
      <div className="jobs-detail-head">
        <div className="entry-title-row">
          <ScoreBadge score={p.score} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2>{p.title}</h2>
            <p className="posting-meta">{postingFacts(p).join(" · ")}</p>
          </div>
          <Link to={`/jobs/postings/${p.id}`} className="btn btn-ghost btn-sm" title="Open full page">
            Full page
          </Link>
        </div>

        <div className="row">
          <PayVsTarget value={p.filter.pay_vs_target} />
          {p.filter.preferred ? <span className="badge badge-ok">Preferred company</span> : null}
          {p.closes_on ? <span className="badge">Closes {formatDate(p.closes_on)}</span> : null}
          {p.freshness === "closed" ? <span className="badge badge-warn">Closed</span> : null}
        </div>
        <PostingLabels labels={p.labels} />
        <FreshnessNote posting={p} />

        <div className="row">
          {p.application_id ? (
            <Button size="sm" onClick={() => navigate(`/tracker/applications/${p.application_id}`)}>
              Open in tracker
            </Button>
          ) : (
            <Button
              size="sm"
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
                size="sm"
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
                size="sm"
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
          {p.url ? (
            <a className="btn btn-ghost btn-sm" href={webHref(p.url)} target="_blank" rel="noopener noreferrer">
              <ExternalIcon />
              Open posting
            </a>
          ) : null}
        </div>
      </div>

      {!p.filter.passed ? (
        <Notice tone="info">
          <strong>Filtered out:</strong> {p.filter.reasons.join(" ")}
        </Notice>
      ) : null}

      {sd ? (
        <div className="stack-sm">
          <div className="row-between">
            <h3>Fit: {sd.score}/100</h3>
            <div className="row">
              {aiOn ? (
                <Button
                  variant="secondary"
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
                Rescore
              </Button>
            </div>
          </div>
          {sd.summary ? <p className="small">{sd.summary}</p> : null}
          {sd.matched.length ? (
            <div className="stack-sm">
              <p className="section-title">Matched</p>
              <ul className="reason-list ok small">
                {sd.matched.map((item, i) => (
                  <li key={i}>
                    {item.requirement}
                    {item.evidence.length ? <span className="muted"> - {item.evidence.join("; ")}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {sd.gaps.length ? (
            <div className="stack-sm">
              <p className="section-title">Gaps</p>
              <ul className="reason-list gap small">
                {sd.gaps.map((g, i) => (
                  <li key={i}>{g}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {sd.red_flags.length ? (
            <div className="stack-sm">
              <p className="section-title">Red flags</p>
              <ul className="reason-list flag small">
                {sd.red_flags.map((g, i) => (
                  <li key={i}>{g}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="stack-sm">
        <h3>Description</h3>
        <pre className="plain-text posting-description">{p.description || "No description was provided."}</pre>
      </div>

      <PostingExtras posting={p} />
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
    <span
      className={`score score-${scoreTone(score.score)}`}
      title={scoreSummary(score)}
      aria-label={`Fit score ${score.score} out of 100`}
    >
      {score.score}
    </span>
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
      <p className="small text-danger">
        Looks closed{p.closed_at ? ` (checked ${formatDate(p.closed_at.slice(0, 10))})` : ""}. {p.closed_reason}
      </p>
    );
  }
  if (p.freshness === "unverified") {
    return (
      <p className="muted small">
        Not checked: this site doesn't allow automated checks. Last seen by a source or alert email{" "}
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
    <ul className="label-list" aria-label="About this job">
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

function postingMetaLine(p: Posting): string {
  return [
    p.sources.join(", "),
    p.posted_at ? `posted ${formatDate(p.posted_at.slice(0, 10))}` : "",
    p.closes_on ? `closes ${formatDate(p.closes_on)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function PostingCard({
  posting: p,
  selected,
  onSelect,
}: {
  posting: Posting;
  selected: boolean;
  onSelect: () => void;
}) {
  const meta = postingMetaLine(p);
  return (
    <li
      className={`posting${p.filter.passed ? "" : " posting-filtered"}${selected ? " is-selected" : ""}`}
      onClick={onSelect}
    >
      <div className="posting-main">
        <ScoreBadge score={p.score} />
        <div className="posting-text">
          <div className="entry-title-row">
            <Link
              to={`/jobs/postings/${p.id}`}
              className="posting-title"
              onClick={(e) => {
                if (window.innerWidth > 1080 && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
                  e.preventDefault();
                  onSelect();
                }
              }}
            >
              {p.title}
            </Link>
            {p.filter.preferred ? <span className="badge badge-ok">Preferred</span> : null}
            <PayVsTarget value={p.filter.pay_vs_target} />
            {p.status === "tracked" ? <span className="badge">In tracker</span> : null}
            {p.freshness === "closed" ? <span className="badge badge-warn">Closed</span> : null}
          </div>
          <p className="posting-meta">{postingFacts(p).join(" · ")}</p>
          <PostingLabels labels={p.labels} />
          {p.filter.reasons.length ? <p className="small text-danger">{p.filter.reasons.join(" ")}</p> : null}
          <FreshnessNote posting={p} />
          {meta ? <p className="posting-meta">{meta}</p> : null}
        </div>
      </div>
    </li>
  );
}

function ImportForm({ onDone }: { onDone: () => void }) {
  const m = useDiscoveryMutations();
  const navigate = useNavigate();
  const [mode, setMode] = useState<"url" | "text">("url");
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [company, setCompany] = useState("");
  const [location, setLocation] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      const posting = await m.importPosting.mutateAsync(
        mode === "url" ? { url: url.trim() } : { text, title: title.trim(), company: company.trim(), location: location.trim(), url: url.trim() },
      );
      onDone();
      navigate(`/jobs/postings/${posting.id}`);
    } catch {
      // shown below
    }
  }

  return (
    <form className="card entry-form" onSubmit={submit}>
      <h2>Add a job you found</h2>
      <div className="segmented" role="radiogroup" aria-label="How to add it">
        <button type="button" role="radio" aria-checked={mode === "url"} onClick={() => setMode("url")}>
          From a link
        </button>
        <button type="button" role="radio" aria-checked={mode === "text"} onClick={() => setMode("text")}>
          Paste the text
        </button>
      </div>
      {mode === "url" ? (
        <Field
          label="Link to the posting"
          type="url"
          required
          value={url}
          hint="CareerLine reads the page once, if the site allows it. Some sites (LinkedIn, Indeed) don't, so paste the text instead."
          onChange={(e) => setUrl(e.target.value)}
        />
      ) : (
        <>
          <div className="form-grid">
            <Field label="Job title" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
            <Field label="Company (optional)" maxLength={200} value={company} onChange={(e) => setCompany(e.target.value)} />
            <Field label="Location (optional)" maxLength={200} value={location} onChange={(e) => setLocation(e.target.value)} />
            <Field label="Link (optional)" type="url" value={url} onChange={(e) => setUrl(e.target.value)} />
          </div>
          <TextAreaField
            label="Job description"
            required
            rows={8}
            maxLength={50_000}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </>
      )}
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
