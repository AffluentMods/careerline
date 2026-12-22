// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { CheckIcon, FlagIcon, PlusIcon } from "../components/icons";
import { Button, FitBadge } from "../components/ui";
import { useAiSettings } from "../lib/ai";
import { useMe } from "../lib/auth";
import { MODE_LABEL, usePostings, useSources } from "../lib/discovery";
import { useFollowUps } from "../lib/followups";
import {
  formatDate,
  localToday,
  OPEN_STAGES,
  STAGE_LABEL,
  useAgenda,
  useTrackerMutations,
  useTrackerSummary,
} from "../lib/tracker";
import { useSummary } from "../lib/vault";

const DUE_SOON_LIMIT = 5;
const MATCH_LIMIT = 5;

type Step = { done: boolean; title: string; body: string; to: string; action: string };

function greetingForNow(firstName: string): string {
  const hour = new Date().getHours();
  const part = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  return firstName ? `${part}, ${firstName}` : part;
}

function moneyRange(
  minCents: number | null,
  maxCents: number | null,
  period: string | null,
  currency: string,
): string {
  const fmt = (cents: number) => {
    const n = cents / 100;
    const sym = currency === "USD" ? "$" : `${currency} `;
    return period === "hour" ? `${sym}${n.toFixed(0)}/hr` : `${sym}${Math.round(n / 1000)}k`;
  };
  if (minCents && maxCents && maxCents !== minCents) return `${fmt(minCents)} to ${fmt(maxCents)}`;
  if (minCents) return fmt(minCents);
  if (maxCents) return fmt(maxCents);
  return "";
}

function AddMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="dropdown-wrap" ref={ref}>
      <Button variant="primary" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="menu">
        <PlusIcon />
        Add
      </Button>
      {open ? (
        <div className="dropdown-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              navigate("/jobs/matches?add=1");
            }}
          >
            Add a job
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              navigate("/tracker/board?add=1");
            }}
          >
            Add an application
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              navigate("/vault/experience");
            }}
          >
            Add to Career Vault
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              navigate("/vault/imports");
            }}
          >
            Import a resume
          </button>
        </div>
      ) : null}
    </div>
  );
}

function SetupSteps({ steps }: { steps: Step[] }) {
  const left = steps.filter((s) => !s.done);
  if (!left.length) return null;
  return (
    <section className="today-section" aria-label="Set up">
      <div className="row-between">
        <h2>
          Set up: {steps.length - left.length} of {steps.length} done
        </h2>
        <Link to="/guide" className="small">
          Picture guide
        </Link>
      </div>
      <ol className="rows-list" style={{ marginTop: 8 }}>
        {steps
          .filter((s) => !s.done)
          .map((s) => (
            <li key={s.title} className="row-between" style={{ gap: 16 }}>
              <div>
                <div className="row-title">{s.title}</div>
                <p className="muted small">{s.body}</p>
              </div>
              <Link className="btn btn-secondary btn-sm" to={s.to}>
                {s.action}
              </Link>
            </li>
          ))}
      </ol>
    </section>
  );
}

export function OverviewPage() {
  const me = useMe();
  const firstName = me.data?.display_name.split(" ")[0] ?? "";
  const summary = useSummary();
  const sources = useSources();
  const ai = useAiSettings();
  const followUps = useFollowUps();
  const review = summary.data?.needs_review ?? 0;
  const today = localToday();
  const agenda = useAgenda(today, 7);
  const tracker = useTrackerSummary(today);
  const trackerMut = useTrackerMutations();
  const matches = usePostings("matches");

  const due = agenda.data ?? [];
  const quiet = followUps.data ?? [];
  const newItems = (matches.data?.items ?? []).filter((p) => p.status === "new");
  const totalMatches = matches.data?.counts.matches ?? newItems.length;
  const verified = summary.data
    ? Object.values(summary.data.kinds).reduce((n, k) => n + k.verified, 0)
    : 0;
  const failing = (sources.data ?? []).filter((s) => s.enabled && s.last_status === "error");

  const steps: Step[] = [
    {
      done: verified > 0,
      title: "Add your experience",
      body: "Import your resume (it becomes drafts you approve) or add roles by hand. Scores and resumes are built from these.",
      to: "/vault",
      action: "Open vault",
    },
    {
      done: (sources.data?.length ?? 0) > 0,
      title: "Tell CareerLine where to look",
      body: "Add job sources: your LinkedIn/Indeed alert emails, remote boards, or companies you like.",
      to: "/jobs/sources",
      action: "Add sources",
    },
    {
      done: Boolean(ai.data && ai.data.provider !== "none"),
      title: "Optional: connect an AI model",
      body: "Better fit scores, tailored resumes with a second-opinion review, and the assistant. Works without it too.",
      to: "/settings/ai",
      action: "Set up AI",
    },
    {
      done: Boolean(me.data?.mfa_enabled),
      title: "Protect your account",
      body: "Turn on two-factor sign-in. Your vault holds your whole work history.",
      to: "/settings/security",
      action: "Turn on",
    },
  ];

  // Build plain-English attention sentence
  const attentionCount = due.filter((d) => d.due_on <= today).length + quiet.length + failing.length;
  const subParts: string[] = [];
  if (attentionCount > 0) {
    subParts.push(`${attentionCount} thing${attentionCount === 1 ? "" : "s"} need${attentionCount === 1 ? "s" : ""} you`);
  }
  if (newItems.length > 0) {
    subParts.push(
      subParts.length
        ? `and there ${newItems.length === 1 ? "is" : "are"} ${newItems.length} new job match${newItems.length === 1 ? "" : "es"}`
        : `${newItems.length} new job match${newItems.length === 1 ? "" : "es"} to look at`,
    );
  }
  const subtitle = subParts.length ? `${subParts.join(", ")}.` : "Nothing urgent right now.";

  // Pick the single "Do this first" action
  const topFailing = failing[0] ?? null;
  const topQuiet = quiet[0] ?? null;
  const topOverdue = due.find((d) => d.due_on <= today) ?? null;

  return (
    <div className="page page-wide">
      <header className="page-head-row">
        <div>
          <h1>{greetingForNow(firstName)}</h1>
          <p className="muted">{subtitle}</p>
        </div>
        <AddMenu />
      </header>

      <div className="today-grid">
        <div className="today-main">
          {topFailing ? (
            <section className="next-box" aria-label="Do this first">
              <div className="next-eyebrow">Do this first</div>
              <div className="row-between" style={{ gap: 16 }}>
                <div>
                  <h2>
                    {failing.length} job source{failing.length === 1 ? " isn't" : "s aren't"} working
                  </h2>
                  <p>{failing.map((s) => `${s.name}: ${s.last_error}`).join(" · ")}</p>
                </div>
                <Link className="btn btn-primary" to="/jobs/sources">
                  Fix source
                </Link>
              </div>
            </section>
          ) : topQuiet ? (
            <section className="next-box" aria-label="Do this first">
              <div className="next-eyebrow">Do this first</div>
              <div className="row-between" style={{ gap: 16 }}>
                <div>
                  <h2>Follow up with {topQuiet.company || topQuiet.title}</h2>
                  <p>
                    {topQuiet.title}. No reply in {topQuiet.days_quiet} days.
                  </p>
                </div>
                <Link className="btn btn-primary" to={`/tracker/applications/${topQuiet.application_id}`}>
                  Draft the note
                </Link>
              </div>
            </section>
          ) : topOverdue ? (
            <section className="next-box" aria-label="Do this first">
              <div className="next-eyebrow">Do this first</div>
              <div className="row-between" style={{ gap: 16 }}>
                <div>
                  <h2>{topOverdue.title}</h2>
                  <p>
                    {topOverdue.company} · Due {formatDate(topOverdue.due_on)}
                  </p>
                </div>
                <Link className="btn btn-primary" to={`/tracker/applications/${topOverdue.application_id}`}>
                  Open
                </Link>
              </div>
            </section>
          ) : review > 0 ? (
            <section className="next-box" aria-label="Do this first">
              <div className="next-eyebrow">Do this first</div>
              <div className="row-between" style={{ gap: 16 }}>
                <div>
                  <h2>
                    Check {review} vault draft{review === 1 ? "" : "s"}
                  </h2>
                  <p>Approve what is true so CareerLine can use it for scores and resumes.</p>
                </div>
                <Link className="btn btn-primary" to="/vault/experience">
                  Review
                </Link>
              </div>
            </section>
          ) : null}

          <section className="today-section" aria-label="This week">
            <div className="row-between">
              <h2>This week</h2>
              <Link to="/tracker/agenda" className="small">
                See agenda
              </Link>
            </div>
            {due.length ? (
              <ul className="rows-list" style={{ marginTop: 6 }}>
                {due.slice(0, DUE_SOON_LIMIT).map((item) => {
                  const overdue = item.due_on < today;
                  const isToday = item.due_on === today;
                  const isReminder = item.source === "reminder";
                  return (
                    <li key={`${item.source}-${item.id}`} className="today-week-row">
                      {isReminder ? (
                        <button
                          type="button"
                          className="check-circle"
                          aria-label={`Mark "${item.title}" done`}
                          onClick={() => trackerMut.updateReminder.mutate({ id: item.id, body: { done: true } })}
                        >
                          <CheckIcon />
                        </button>
                      ) : (
                        <span className="today-flag" aria-hidden="true">
                          <FlagIcon />
                        </span>
                      )}
                      <div className="today-week-text">
                        <Link to={`/tracker/applications/${item.application_id}`} className="row-title">
                          {item.title}
                        </Link>
                        <div className="muted small">
                          {item.company}
                          {item.application_title ? ` · ${item.application_title}` : ""}
                        </div>
                      </div>
                      <span className={`small${overdue || isToday ? " text-danger" : " muted"}`}>
                        {isToday ? "Today" : formatDate(item.due_on)}
                        {item.due_time ? `, ${item.due_time.slice(0, 5)}` : ""}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="muted small" style={{ marginTop: 8 }}>
                Nothing due in the next 7 days.
              </p>
            )}
          </section>

          {tracker.data && tracker.data.open_total > 0 ? (
            <section className="today-section" aria-label="Your pipeline">
              <div className="row-between">
                <h2>Your pipeline</h2>
                <Link to="/tracker/board" className="small">
                  Open tracker
                </Link>
              </div>
              <div className="stats-bar" style={{ marginTop: 14 }}>
                {OPEN_STAGES.map((s) => (
                  <Link key={s} to="/tracker/board" className="stat-item">
                    <span className="stat-num">{tracker.data.stages[s] ?? 0}</span>
                    <span className="muted small">{STAGE_LABEL[s]}</span>
                  </Link>
                ))}
              </div>
            </section>
          ) : null}

          <SetupSteps steps={steps} />
        </div>

        <aside className="today-rail" aria-label="Matches and waiting items">
          <section aria-label="New matches">
            <div className="row-between">
              <h2>New matches</h2>
              <Link to="/jobs/matches" className="small">
                See all {totalMatches}
              </Link>
            </div>
            {matches.isPending ? <p className="muted small" style={{ marginTop: 10 }}>Loading...</p> : null}
            {!matches.isPending && !newItems.length ? (
              <p className="muted small" style={{ marginTop: 10 }}>
                No new matches yet. Add sources in Search setup and they&apos;ll show up here.
              </p>
            ) : null}
            <ul className="today-matches">
              {newItems.slice(0, MATCH_LIMIT).map((p) => (
                <li key={p.id}>
                  <Link to={`/jobs/postings/${p.id}`} className="today-match-row">
                    <FitBadge score={p.score?.score} />
                    <div className="today-match-text">
                      <div className="row-title">{p.title}</div>
                      <div className="small">{p.company}</div>
                      <div className="muted small">
                        {[
                          p.work_mode ? MODE_LABEL[p.work_mode] : p.location,
                          moneyRange(p.pay_min_cents, p.pay_max_cents, p.pay_period, p.currency),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          </section>

          {review > 0 || quiet.length > 1 ? (
            <section className="today-rail-sec" aria-label="Also waiting">
              <h2>Also waiting</h2>
              <ul className="rows-list" style={{ marginTop: 6 }}>
                {review > 0 ? (
                  <li className="row-between" style={{ gap: 12 }}>
                    <div>
                      <div className="row-title">
                        {review} vault draft{review === 1 ? "" : "s"} to check
                      </div>
                      <div className="muted small">Not used for scores or resumes yet</div>
                    </div>
                    <Link className="btn btn-secondary btn-sm" to="/vault/experience">
                      Review
                    </Link>
                  </li>
                ) : null}
                {quiet.slice(topQuiet ? 1 : 0, 3).map((item) => (
                  <li key={item.application_id} className="row-between" style={{ gap: 12 }}>
                    <div>
                      <div className="row-title">{item.company || item.title}</div>
                      <div className="muted small">Quiet for {item.days_quiet} days</div>
                    </div>
                    <Link className="btn btn-secondary btn-sm" to={`/tracker/applications/${item.application_id}`}>
                      Follow up
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
