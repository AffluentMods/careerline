// SPDX-License-Identifier: Apache-2.0
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { DraftNotice } from "../../components/FormExtras";
import { ExternalIcon, GearIcon } from "../../components/icons";
import { LoadError, StaleNotice } from "../../components/Load";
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
import { useDraft } from "../../lib/drafts";
import { formatDate, formatPay } from "../../lib/tracker";
import { useLeave } from "../../lib/unsaved";
import { useWide } from "../../lib/useWide";
import { EmployersTab } from "./EmployersTab";
import { FiltersTab } from "./FiltersTab";
import {
  FilteredNote,
  FreshnessNote,
  PostingActions,
  postingByline,
  PostingChanges,
  PostingFacts,
  PostingLabels,
  postingWhere,
  ScoreBadge,
  usePostingActions,
  WhyItFits,
} from "./posting-parts";
import type { PostingFrom } from "./PostingPage";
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
  if (view === "saved") return 'Nothing saved yet. Press "Save for later" on a job to keep it here.';
  if (view === "filtered") return "Your filters haven't held anything back.";
  if (view === "closed") {
    return "No closed jobs. Saved and tracked jobs are checked once a day, and strong new matches every three days.";
  }
  return "Nothing dismissed.";
}

/** What a list needs to find its way back: the search, the order and the open job, kept in the address. */
function useListState() {
  const [params, setParams] = useSearchParams();
  const urlQ = params.get("q") ?? "";
  const urlSort = params.get("sort");
  const urlJob = params.get("job");
  const [q, setQ] = useState(urlQ);
  const [sortBy, setSortBy] = useState<SortBy>(urlSort === "newest" || urlSort === "pay" ? urlSort : "fit");
  const [selectedId, setSelectedId] = useState<string | null>(urlJob);

  // Written a moment later, so typing and moving fast through the list stay quick.
  useEffect(() => {
    const want: Record<string, string> = {
      q: q.trim(),
      sort: sortBy === "fit" ? "" : sortBy,
      job: selectedId ?? "",
    };
    const timer = window.setTimeout(() => {
      if (want.q === urlQ && want.sort === (urlSort ?? "") && want.job === (urlJob ?? "")) return;
      setParams(
        (now) => {
          const next = new URLSearchParams(now);
          for (const [key, value] of Object.entries(want)) {
            if (value) next.set(key, value);
            else next.delete(key);
          }
          return next;
        },
        { replace: true },
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [q, sortBy, selectedId, urlQ, urlSort, urlJob, setParams]);

  return { q, setQ, search: urlQ, sortBy, setSortBy, selectedId, setSelectedId };
}

/** The job after the one that left the list, or the one before it at the end. */
export function neighbour(before: string[], gone: string, now: string[]): string | null {
  const at = before.indexOf(gone);
  if (at < 0) return null;
  const left = new Set(now);
  return before.slice(at + 1).find((id) => left.has(id)) ?? before.slice(0, at).reverse().find((id) => left.has(id)) ?? null;
}

type Status = "new" | "saved" | "dismissed";

/** What can be done with several jobs at once, depending on the list they're in. */
function bulkChoices(view: View): { status: Status; label: string; done: string }[] {
  const save = { status: "saved" as const, label: "Save for later", done: "Saved" };
  const dismiss = { status: "dismissed" as const, label: "Dismiss", done: "Dismissed" };
  if (view === "saved") return [{ status: "new", label: "Remove from Saved", done: "Removed from Saved:" }, dismiss];
  if (view === "dismissed") return [{ status: "new", label: "Restore", done: "Restored" }, save];
  return [save, dismiss];
}

const jobs = (n: number) => `${n} job${n === 1 ? "" : "s"}`;

function PostingsView({ view }: { view: View }) {
  const { q, setQ, search, sortBy, setSortBy, selectedId, setSelectedId } = useListState();
  const postings = usePostings(view, search.trim());
  const { m, toggleSaved, toggleDismissed, track } = usePostingActions();
  const toast = useToast();
  const wide = useWide();
  const list = useRef<HTMLDivElement>(null);
  /** Ids picked for a bulk action, or null while not picking. */
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);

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

  // When the open job leaves the list, open its neighbour, not the top of the list.
  const [known, setKnown] = useState<Posting[]>(ordered);
  if (known !== ordered) {
    setKnown(ordered);
    const now = ordered.map((p) => p.id);
    if (selectedId && !now.includes(selectedId)) {
      const next = neighbour(
        known.map((p) => p.id),
        selectedId,
        now,
      );
      if (next) setSelectedId(next);
    }
  }

  // With room for details beside the list, one job is always open. Otherwise only the keys pick one.
  const chosen = ordered.find((p) => p.id === selectedId) ?? (wide ? ordered[0] : undefined) ?? null;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target) || !ordered.length) return;
      if (document.querySelector("[role=dialog], [role=alertdialog]")) return;
      const at = chosen ? ordered.indexOf(chosen) : -1;
      if (e.key === "j" || e.key === "k") {
        e.preventDefault();
        const next = ordered[Math.max(0, Math.min(ordered.length - 1, at + (e.key === "j" ? 1 : -1)))]!;
        setSelectedId(next.id);
        list.current?.querySelector(`[data-posting="${next.id}"]`)?.scrollIntoView?.({ block: "nearest" });
      } else if (chosen && chosen.status !== "tracked" && ["s", "d", "t"].includes(e.key)) {
        e.preventDefault();
        // A key held down would run through the whole list.
        if (e.repeat) return;
        setSelectedId(chosen.id);
        if (e.key === "s") toggleSaved(chosen);
        else if (e.key === "d") toggleDismissed(chosen);
        else void track(chosen);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ordered, chosen, setSelectedId, toggleSaved, toggleDismissed, track]);

  async function setMany(items: Posting[], status: Status, done: string) {
    const ids = items.filter((p) => p.status !== "tracked").map((p) => p.id);
    if (!ids.length) {
      toast.push("Those jobs are in your Tracker, so they stay as they are.");
      return;
    }
    // Undo puts each job back where it was.
    const before = new Map<Status, string[]>();
    for (const p of items) {
      if (p.status !== "tracked") before.set(p.status, [...(before.get(p.status) ?? []), p.id]);
    }
    try {
      await m.bulkStatus.mutateAsync({ ids, status });
      setPicked(null);
      toast.push(`${done} ${jobs(ids.length)}`, {
        label: "Undo",
        onClick: () =>
          void (async () => {
            try {
              for (const [was, group] of before) await m.bulkStatus.mutateAsync({ ids: group, status: was });
            } catch (err) {
              toast.push(`That wasn't undone. ${errorMessage(err)}`);
            }
          })(),
      });
    } catch (err) {
      toast.push(`Nothing was changed. ${errorMessage(err)}`);
    }
  }

  function togglePick(id: string) {
    setPicked((now) => {
      const next = new Set(now ?? []);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  const setup = (
    <Link to="/jobs/sources" className="btn btn-secondary phone-only jobs-setup">
      <GearIcon />
      Search setup
    </Link>
  );

  if (postings.isPending) return <FullPageLoader />;
  if (!postings.data) return <LoadError error={postings.error} onRetry={postings.refetch} />;
  if (!postings.data.items.length && !search && !q) {
    const none = view === "matches" && postings.data.counts.all === 0;
    return (
      <div className="empty">
        <StaleNotice query={postings} />
        <p>{emptyText(view, postings.data.counts.all)}</p>
        {none ? (
          <Link className="btn btn-secondary" to="/jobs/sources">
            Add a source
          </Link>
        ) : (
          setup
        )}
      </div>
    );
  }

  const total = Math.max(postings.data.total ?? 0, postings.data.items.length);
  const back: PostingFrom = {
    from: `/jobs/${view}${listQuery(q, sortBy, selectedId)}`,
    label: (VIEWS.find((v) => v.slug === view)?.label ?? "matches").toLowerCase(),
  };
  const row = (p: Posting) => (
    <PostingRow
      key={p.id}
      posting={p}
      selected={p.id === chosen?.id}
      wide={wide}
      back={back}
      picked={picked ? picked.has(p.id) : null}
      onPick={() => togglePick(p.id)}
      onSelect={() => setSelectedId(p.id)}
    />
  );
  const pickedItems = picked ? ordered.filter((p) => picked.has(p.id)) : [];
  return (
    <div className="split">
      <div className="split-side" ref={list}>
        <StaleNotice query={postings} />
        <div className="jobs-tools">
          <SearchField label="Search these jobs" placeholder="Search" className="grow" value={q} onChange={setQ} />
          <select aria-label="Sort jobs" value={sortBy} onChange={(e) => setSortBy(e.target.value as SortBy)}>
            <option value="fit">Best fit</option>
            <option value="newest">Newest</option>
            <option value="pay">Highest pay</option>
          </select>
          <Button
            variant="secondary"
            aria-pressed={picked !== null}
            onClick={() => setPicked(picked ? null : new Set())}
          >
            {picked ? "Done" : "Select"}
          </Button>
          {setup}
        </div>
        {picked ? (
          <div className="bulk jobs-bulk" role="group" aria-label="Selected jobs">
            <strong role="status">{pickedItems.length} selected</strong>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setPicked(pickedItems.length === ordered.length ? new Set() : new Set(ordered.map((p) => p.id)))
              }
            >
              {pickedItems.length === ordered.length ? "Select none" : `Select all ${ordered.length}`}
            </Button>
            {bulkChoices(view).map((c) => (
              <Button
                key={c.status}
                variant="secondary"
                size="sm"
                disabled={!pickedItems.length}
                busy={m.bulkStatus.isPending && m.bulkStatus.variables?.status === c.status}
                onClick={() => void setMany(pickedItems, c.status, c.done)}
              >
                {c.label}
              </Button>
            ))}
          </div>
        ) : null}
        {ordered.length === 0 ? (
          <p className="muted jobs-none" role="status">
            {postings.isPlaceholderData ? "Searching..." : <>No jobs match &ldquo;{q.trim()}&rdquo;.</>}
          </p>
        ) : null}
        <ul>{main.map(row)}</ul>
        {weak.length ? (
          <>
            <div className="jobs-weak row-between">
              <span className="muted">
                {weak.length} weak match{weak.length === 1 ? "" : "es"}, under 40
              </span>
              <Button
                variant="ghost"
                size="sm"
                busy={m.bulkStatus.isPending}
                onClick={() => void setMany(weak, "dismissed", "Dismissed")}
              >
                {weak.length === 1 ? "Dismiss it" : weak.length === 2 ? "Dismiss both" : "Dismiss all"}
              </Button>
            </div>
            <ul>{weak.map(row)}</ul>
          </>
        ) : null}
        {postings.hasNextPage ? (
          <div className="jobs-more row-between">
            <span className="muted small">
              Showing {postings.data.items.length} of {total}
            </span>
            <Button
              variant="secondary"
              size="sm"
              busy={postings.isFetchingNextPage}
              onClick={() => void postings.fetchNextPage()}
            >
              Show more
            </Button>
          </div>
        ) : null}
        {wide ? (
          <p className="muted small jobs-keys">
            Keys: J and K move through the list, S saves, D dismisses, T adds to your Tracker.
          </p>
        ) : null}
      </div>
      {wide && chosen ? <PostingDetails id={chosen.id} back={back} /> : null}
    </div>
  );
}

function listQuery(q: string, sortBy: SortBy, job: string | null): string {
  const params = new URLSearchParams();
  if (q.trim()) params.set("q", q.trim());
  if (sortBy !== "fit") params.set("sort", sortBy);
  if (job) params.set("job", job);
  const text = params.toString();
  return text ? `?${text}` : "";
}

function PostingRow({
  posting: p,
  selected,
  wide,
  back,
  picked,
  onPick,
  onSelect,
}: {
  posting: Posting;
  selected: boolean;
  wide: boolean;
  back: PostingFrom;
  /** null while the list isn't in picking mode. */
  picked: boolean | null;
  onPick: () => void;
  onSelect: () => void;
}) {
  const text = (
    <>
      <div>{p.company}</div>
      <div className="muted small">
        {[postingWhere(p), p.closes_on ? `closes ${formatDate(p.closes_on)}` : ""].filter(Boolean).join(", ")}
      </div>
      <div className="muted small">{formatPay(p) || "No pay posted"}</div>
      {p.filter.reasons.length ? <p className="small text-danger">{p.filter.reasons.join(" ")}</p> : null}
      <FreshnessNote posting={p} />
    </>
  );
  if (picked !== null) {
    return (
      <li data-posting={p.id}>
        <label className={`job-row job-pick${picked ? " is-on" : ""}`}>
          <input
            type="checkbox"
            checked={picked}
            onChange={onPick}
            aria-label={`Select ${p.title}${p.company ? ` at ${p.company}` : ""}`}
          />
          <ScoreBadge posting={p} />
          <div className="grow">
            <span className="job-title">{p.title}</span>
            {text}
          </div>
        </label>
      </li>
    );
  }
  return (
    <li className={`job-row${selected ? " is-on" : ""}`} data-posting={p.id}>
      <ScoreBadge posting={p} />
      <div className="grow">
        <Link
          to={`/jobs/postings/${p.id}`}
          state={back}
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
        {text}
      </div>
    </li>
  );
}

function PostingDetails({ id, back }: { id: string; back: PostingFrom }) {
  const posting = usePosting(id);
  if (!posting.data) {
    return (
      <section className="split-main" aria-label="Job details">
        {posting.isError ? <LoadError error={posting.error} onRetry={posting.refetch} /> : <FullPageLoader />}
      </section>
    );
  }
  const p = posting.data;
  return (
    <section className="split-main job-details" aria-label="Job details" key={p.id}>
      <header className="job-head">
        <ScoreBadge posting={p} />
        <div className="grow">
          <h2>{p.title}</h2>
          <p className="muted">{postingByline(p)}</p>
        </div>
        <Link
          className="icon-btn"
          to={`/jobs/postings/${p.id}`}
          state={back}
          aria-label="Open full page"
          title="Open full page"
        >
          <ExternalIcon />
        </Link>
      </header>
      <PostingActions posting={p} />
      <FreshnessNote posting={p} />
      <div className="job-facts">
        <PostingFacts posting={p} />
      </div>
      <PostingLabels labels={p.labels} />
      <FilteredNote posting={p} />
      <PostingChanges posting={p} />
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

/** The address when the text is only a link, also without "https://" in front. Otherwise null. */
export function asLink(raw: string): string | null {
  const text = raw.trim();
  if (/^https?:\/\/\S+$/i.test(text)) return text;
  if (/^(www\.\S+\.\S+|([a-z0-9-]+\.)+[a-z]{2,}\/\S*)$/i.test(text)) return `https://${text}`;
  return null;
}

function ImportForm({ onDone }: { onDone: () => void }) {
  const m = useDiscoveryMutations();
  const navigate = useNavigate();
  const draft = useDraft("add-job", { raw: "", title: "", company: "", location: "" });
  const leave = useLeave();
  const { raw, title, company, location } = draft.value;
  const set = (change: Partial<typeof draft.value>) => draft.set((now) => ({ ...now, ...change }));
  const text = raw.trim();
  const link = asLink(text);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text) return;
    try {
      const posting = await m.importPosting.mutateAsync(
        link
          ? { url: link }
          : {
              text,
              title: title.trim() || (text.split("\n")[0] ?? "").slice(0, 120),
              company: company.trim(),
              location: location.trim(),
              url: "",
            },
      );
      draft.done();
      onDone();
      navigate(`/jobs/postings/${posting.id}`);
    } catch {
      // shown below
    }
  }

  return (
    <form onSubmit={submit}>
      <DraftNotice draft={draft} />
      <TextAreaField
        label="Link or posting text"
        required
        rows={11}
        maxLength={50_000}
        placeholder="https://example.com/careers/data-analyst"
        hint="LinkedIn and Indeed don't allow reading their pages. For those, paste the text."
        value={raw}
        onChange={(e) => set({ raw: e.target.value })}
      />
      {text && !link ? (
        <>
          <Field label="Job title (optional)" maxLength={200} value={title} onChange={(e) => set({ title: e.target.value })} />
          <div className="form-grid">
            <Field label="Company (optional)" maxLength={200} value={company} onChange={(e) => set({ company: e.target.value })} />
            <Field label="Location (optional)" maxLength={200} value={location} onChange={(e) => set({ location: e.target.value })} />
          </div>
        </>
      ) : null}
      {m.importPosting.error ? <Notice>{errorMessage(m.importPosting.error)}</Notice> : null}
      <div className="row drawer-foot">
        <Button type="submit" busy={m.importPosting.isPending}>
          Add job
        </Button>
        <Button type="button" variant="ghost" onClick={() => leave(onDone)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
