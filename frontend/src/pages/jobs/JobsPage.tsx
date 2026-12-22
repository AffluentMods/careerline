// SPDX-License-Identifier: Apache-2.0
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ExternalIcon, GearIcon } from "../../components/icons";
import { AddButton, PageHead, SectionTabs } from "../../components/PageHead";
import { ReadyButtons } from "../../components/ReadyRows";
import { useToast } from "../../components/Toast";
import {
  Button,
  Field,
  FullPageLoader,
  Notice,
  SearchField,
  SlideDrawer,
  TextAreaField,
} from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { useDiscoveryMutations, usePosting, usePostings, type Posting, type View } from "../../lib/discovery";
import { formatDate, formatPay } from "../../lib/tracker";
import { useWide } from "../../lib/useWide";
import { EmployersTab } from "./EmployersTab";
import { FiltersTab } from "./FiltersTab";
import {
  DismissButton,
  FilteredNote,
  FreshnessNote,
  postingByline,
  PostingFacts,
  PostingLabels,
  postingWhere,
  SaveButton,
  ScoreBadge,
  TrackButton,
  usePostingActions,
  WhyItFits,
} from "./posting-parts";
import { SourcesTab } from "./SourcesTab";

const VIEWS: { slug: View; label: string }[] = [
  { slug: "matches", label: "Matches" },
  { slug: "saved", label: "Saved" },
  { slug: "filtered", label: "Filtered out" },
  { slug: "closed", label: "Closed" },
  { slug: "dismissed", label: "Dismissed" },
];

const VIEW_SENTENCE: Partial<Record<View, string>> = {
  saved: "Jobs you want to come back to.",
  filtered: "Jobs your filters held back, with the reason.",
  closed: "Jobs that look closed. Saved and tracked jobs are checked once a day.",
  dismissed: "Jobs you said no to. Restore any of them.",
};

/** "1 strong match and 2 possible ones to look at." */
export function matchSentence(items: Posting[]): string {
  const strong = items.filter((p) => p.score && p.score.score >= 80).length;
  const possible = items.filter((p) => p.score && p.score.score >= 60 && p.score.score < 80).length;
  const parts: string[] = [];
  if (strong) parts.push(`${strong} strong match${strong === 1 ? "" : "es"}`);
  if (possible) {
    const noun = strong ? (possible === 1 ? "one" : "ones") : possible === 1 ? "match" : "matches";
    parts.push(`${possible} possible ${noun}`);
  }
  if (parts.length) return `${parts.join(" and ")} to look at.`;
  if (items.length) return "No strong matches right now.";
  return "Jobs from your sources, checked against your filters.";
}

export function JobsPage() {
  const { tab } = useParams();
  if (tab === "sources") return <SourcesTab />;
  if (tab === "filters") return <FiltersTab />;
  if (tab === "employers") return <EmployersTab />;
  const view = VIEWS.find((v) => v.slug === tab);
  if (!view) return <Navigate to="/jobs/matches" replace />;
  return <JobsView view={view.slug} />;
}

function JobsView({ view }: { view: View }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const matches = usePostings("matches");
  const counts = matches.data?.counts;

  function closeAdd() {
    setAdding(false);
    if (searchParams.has("add")) {
      const next = new URLSearchParams(searchParams);
      next.delete("add");
      setSearchParams(next, { replace: true });
    }
  }

  return (
    <div className="page">
      <div className="tabbed">
        <PageHead
          inBar
          title="Jobs"
          sub={VIEW_SENTENCE[view] ?? matchSentence(matches.data?.items ?? [])}
          actions={<AddButton label="Add a job" onClick={() => setAdding(true)} />}
        />
        <SectionTabs
          label="Job views"
          tabs={VIEWS.map((v) => ({ to: `/jobs/${v.slug}`, label: v.label, count: counts?.[v.slug] }))}
          end={
            <Link to="/jobs/sources">
              <GearIcon />
              Search setup
            </Link>
          }
        />
      </div>
      <PostingsView key={view} view={view} />
      <SlideDrawer
        open={adding || searchParams.get("add") === "1"}
        title="Add a job"
        subtitle="Paste the link or the whole posting. CareerLine works out which one it is."
        onClose={closeAdd}
      >
        <ImportForm onDone={closeAdd} />
      </SlideDrawer>
    </div>
  );
}

type SortBy = "fit" | "newest" | "pay";

function yearlyPay(p: Posting): number {
  const cents = p.pay_max_cents ?? p.pay_min_cents ?? 0;
  return p.pay_period === "hour" ? cents * 2080 : cents;
}

export function sortPostings(items: Posting[], by: SortBy): Posting[] {
  if (by === "fit") return items; // the server's order
  return [...items].sort((a, b) =>
    by === "pay"
      ? yearlyPay(b) - yearlyPay(a)
      : (b.posted_at ?? b.first_seen_at).localeCompare(a.posted_at ?? a.first_seen_at),
  );
}

function isTyping(el: EventTarget | null): boolean {
  return (
    el instanceof HTMLElement && (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || el.isContentEditable)
  );
}

function emptyText(view: View, all: number | undefined): string {
  if (view === "matches") {
    return all === 0
      ? "No jobs yet. Add a source, or paste a job you found."
      : "Nothing matches right now. Check Filtered out to see why.";
  }
  if (view === "saved") return "Nothing saved yet. Press Save on a job to keep it here.";
  if (view === "filtered") return "Your filters haven't held anything back.";
  if (view === "closed") {
    return "No closed jobs. Saved and tracked jobs are checked once a day, and strong new matches every three days.";
  }
  return "Nothing dismissed.";
}

function PostingsView({ view }: { view: View }) {
  const postings = usePostings(view);
  const { m, toggleSaved, toggleDismissed, track } = usePostingActions();
  const toast = useToast();
  const wide = useWide();
  const list = useRef<HTMLDivElement>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [q, setQ] = useState("");
  const [sortBy, setSortBy] = useState<SortBy>("fit");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const all = postings.data?.items;
  const { main, weak, ordered } = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const shown = sortPostings(
      (all ?? []).filter((p) => `${p.title} ${p.company} ${p.location}`.toLowerCase().includes(needle)),
      sortBy,
    );
    const isWeak = (p: Posting) => view === "matches" && p.status === "new" && p.score !== null && p.score.score < 40;
    const strongFirst = shown.filter((p) => !isWeak(p));
    const last = shown.filter(isWeak);
    return { main: strongFirst, weak: last, ordered: [...strongFirst, ...last] };
  }, [all, q, sortBy, view]);

  // With room for details beside the list, one job is always open. Otherwise only the keys pick one.
  const chosen = ordered.find((p) => p.id === selectedId) ?? (wide ? ordered[0] : undefined) ?? null;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target) || !ordered.length) return;
      if (document.querySelector("[role=dialog]")) return;
      const at = chosen ? ordered.indexOf(chosen) : -1;
      if (e.key === "j" || e.key === "k") {
        e.preventDefault();
        const next = ordered[Math.max(0, Math.min(ordered.length - 1, at + (e.key === "j" ? 1 : -1)))]!;
        setSelectedId(next.id);
        list.current?.querySelector(`[data-posting="${next.id}"]`)?.scrollIntoView?.({ block: "nearest" });
      } else if (chosen && chosen.status !== "tracked" && ["s", "d", "t"].includes(e.key)) {
        e.preventDefault();
        if (e.key === "s") toggleSaved(chosen);
        else if (e.key === "d") toggleDismissed(chosen);
        else void track(chosen);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ordered, chosen, toggleSaved, toggleDismissed, track]);

  async function dismissWeak() {
    const ids = weak.map((p) => p.id);
    setBulkBusy(true);
    try {
      await Promise.all(ids.map((id) => m.setStatus.mutateAsync({ id, status: "dismissed" })));
      toast.push(`Dismissed ${ids.length} weak match${ids.length === 1 ? "" : "es"}`, {
        label: "Undo",
        onClick: () => void Promise.all(ids.map((id) => m.setStatus.mutateAsync({ id, status: "new" }))),
      });
    } catch (err) {
      toast.push(errorMessage(err));
    } finally {
      setBulkBusy(false);
    }
  }

  if (postings.isPending) return <FullPageLoader />;
  if (postings.isError) return <Notice>{errorMessage(postings.error)}</Notice>;
  if (!postings.data.items.length) {
    const none = view === "matches" && postings.data.counts.all === 0;
    return (
      <div className="empty">
        <p>{emptyText(view, postings.data.counts.all)}</p>
        {none ? (
          <Link className="btn btn-secondary" to="/jobs/sources">
            Add a source
          </Link>
        ) : null}
      </div>
    );
  }

  const row = (p: Posting) => (
    <PostingRow key={p.id} posting={p} selected={p.id === chosen?.id} wide={wide} onSelect={() => setSelectedId(p.id)} />
  );
  return (
    <div className="split">
      <div className="split-side" ref={list}>
        <div className="jobs-tools">
          <SearchField label="Filter matches" className="grow" value={q} onChange={setQ} />
          <select aria-label="Sort jobs" value={sortBy} onChange={(e) => setSortBy(e.target.value as SortBy)}>
            <option value="fit">Best fit</option>
            <option value="newest">Newest</option>
            <option value="pay">Highest pay</option>
          </select>
          <Link to="/jobs/sources" className="icon-btn phone-only" aria-label="Search setup">
            <GearIcon />
          </Link>
        </div>
        {ordered.length === 0 ? <p className="muted jobs-none">No jobs match &ldquo;{q.trim()}&rdquo;.</p> : null}
        <ul>{main.map(row)}</ul>
        {weak.length ? (
          <>
            <div className="jobs-weak row-between">
              <span className="muted">
                {weak.length} weak match{weak.length === 1 ? "" : "es"}, under 40
              </span>
              <Button variant="ghost" size="sm" busy={bulkBusy} onClick={() => void dismissWeak()}>
                {weak.length === 1 ? "Dismiss it" : weak.length === 2 ? "Dismiss both" : "Dismiss all"}
              </Button>
            </div>
            <ul>{weak.map(row)}</ul>
          </>
        ) : null}
        {wide ? (
          <p className="muted small jobs-keys">
            Keys: J and K move through the list, S saves, D dismisses, T tracks.
          </p>
        ) : null}
      </div>
      {wide && chosen ? <PostingDetails id={chosen.id} /> : null}
    </div>
  );
}

function PostingRow({
  posting: p,
  selected,
  wide,
  onSelect,
}: {
  posting: Posting;
  selected: boolean;
  wide: boolean;
  onSelect: () => void;
}) {
  return (
    <li className={`job-row${selected ? " is-on" : ""}`} data-posting={p.id}>
      <ScoreBadge score={p.score} />
      <div className="grow">
        <Link
          to={`/jobs/postings/${p.id}`}
          className="job-title"
          aria-current={selected ? "true" : undefined}
          onClick={(e) => {
            if (wide && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
              e.preventDefault();
              onSelect();
            }
          }}
        >
          {p.title}
        </Link>
        <div>{p.company}</div>
        <div className="muted small">
          {[postingWhere(p), p.closes_on ? `closes ${formatDate(p.closes_on)}` : ""].filter(Boolean).join(", ")}
        </div>
        <div className="muted small">{formatPay(p) || "No pay posted"}</div>
        {p.filter.reasons.length ? <p className="small text-danger">{p.filter.reasons.join(" ")}</p> : null}
        <FreshnessNote posting={p} />
      </div>
    </li>
  );
}

function PostingDetails({ id }: { id: string }) {
  const posting = usePosting(id);
  if (!posting.data) {
    return (
      <section className="split-main" aria-label="Job details">
        {posting.isError ? <Notice>{errorMessage(posting.error)}</Notice> : <FullPageLoader />}
      </section>
    );
  }
  const p = posting.data;
  return (
    <section className="split-main job-details" aria-label="Job details" key={p.id}>
      <header className="job-head">
        <ScoreBadge score={p.score} />
        <div className="grow">
          <h2>{p.title}</h2>
          <p className="muted">{postingByline(p)}</p>
        </div>
        <Link className="icon-btn" to={`/jobs/postings/${p.id}`} aria-label="Open full page" title="Open full page">
          <ExternalIcon />
        </Link>
      </header>
      <div className="row">
        <TrackButton posting={p} />
        <SaveButton posting={p} />
        <DismissButton posting={p} />
      </div>
      <div className="job-facts">
        <PostingFacts posting={p} />
      </div>
      <PostingLabels labels={p.labels} />
      <FilteredNote posting={p} />
      <section className="stack-sm">
        <h2>{p.score_detail && !p.score_detail.matched.length ? "How it was scored" : "Why it fits"}</h2>
        <WhyItFits posting={p} />
      </section>
      <section className="stack-sm">
        <h2>Description</h2>
        <pre className="plain-text prose">{p.description || "No description was provided."}</pre>
      </section>
      <ReadyButtons postingId={p.id} />
    </section>
  );
}

function ImportForm({ onDone }: { onDone: () => void }) {
  const m = useDiscoveryMutations();
  const navigate = useNavigate();
  const [raw, setRaw] = useState("");
  const [title, setTitle] = useState("");
  const [company, setCompany] = useState("");
  const [location, setLocation] = useState("");
  const text = raw.trim();
  const isLink = /^https?:\/\/\S+$/i.test(text);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text) return;
    try {
      const posting = await m.importPosting.mutateAsync(
        isLink
          ? { url: text }
          : {
              text,
              title: title.trim() || (text.split("\n")[0] ?? "").slice(0, 120),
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
    <form onSubmit={submit}>
      <TextAreaField
        label="Link or posting text"
        required
        rows={11}
        maxLength={50_000}
        placeholder="https://example.com/careers/data-analyst"
        hint="LinkedIn and Indeed don't allow reading their pages. For those, paste the text."
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
      />
      {text && !isLink ? (
        <>
          <Field label="Job title (optional)" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
          <div className="form-grid">
            <Field label="Company (optional)" maxLength={200} value={company} onChange={(e) => setCompany(e.target.value)} />
            <Field label="Location (optional)" maxLength={200} value={location} onChange={(e) => setLocation(e.target.value)} />
          </div>
        </>
      ) : null}
      {m.importPosting.error ? <Notice>{errorMessage(m.importPosting.error)}</Notice> : null}
      <div className="row drawer-foot">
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
