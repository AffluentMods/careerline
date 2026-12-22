// SPDX-License-Identifier: Apache-2.0
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { PlusIcon } from "../components/icons";
import { LoadError, Placeholder, StaleNotice } from "../components/Load";
import { Menu } from "../components/Menu";
import { PageHead } from "../components/PageHead";
import { Button, FitBadge } from "../components/ui";
import { useAiSettings } from "../lib/ai";
import { useMe } from "../lib/auth";
import { isLimited, usePostings, useSources, type Posting } from "../lib/discovery";
import { useQuiet, type FollowUpItem } from "../lib/followups";
import { greeting } from "../lib/greeting";
import { useReminderActions } from "../lib/reminders";
import {
  dueInWords,
  formatPay,
  localToday,
  OPEN_STAGES,
  STAGE_LABEL,
  useAgenda,
  useTrackerSummary,
  type AgendaItem,
} from "../lib/tracker";
import { draftClaim, entryTitle, sectionOf, useEntries, useSummary } from "../lib/vault";
import { AgendaRow, agendaTitle } from "./tracker/AgendaTab";
import { FollowUpDrawer } from "./tracker/FollowUps";

const WEEK_LIMIT = 5;
const MATCH_LIMIT = 3;

/** The one sentence under the greeting: what's due, then deadlines, then new matches. */
export function todaySentence(agenda: AgendaItem[], quiet: number, matches: number, today: string): string {
  const now = agenda.filter((a) => a.due_on <= today);
  const parts: string[] = [];
  if (now.length) {
    const what = now.every((a) => a.kind === "follow_up") ? "follow-up" : "thing";
    const when = now.some((a) => a.due_on < today) ? "due or overdue" : "due today";
    parts.push(`${now.length} ${what}${now.length === 1 ? " is" : "s are"} ${when}`);
  }
  const offer = agenda.find((a) => a.source === "offer_deadline" && a.due_on > today);
  if (offer) parts.push(`an offer needs an answer by ${dueInWords({ due_on: offer.due_on, due_time: null }, today)}`);
  if (!parts.length && quiet) {
    parts.push(`${quiet} application${quiet === 1 ? " has" : "s have"} gone quiet`);
  }
  if (!parts.length && matches) {
    parts.push(`${matches} new match${matches === 1 ? "" : "es"} to look at`);
  }
  if (!parts.length) return "Nothing urgent right now.";
  const text = parts.join(", and ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** New postings worth opening: weak ones stay in the Jobs list. */
export function worthALook(items: Posting[]): Posting[] {
  return items.filter((p) => p.status === "new" && (!p.score || p.score.score >= 60)).slice(0, MATCH_LIMIT);
}

/** The agenda without what "Do this first" already says. */
export function restOfWeek(agenda: AgendaItem[], quiet: FollowUpItem | null, featured: AgendaItem | null, today: string) {
  return agenda.filter(
    (a) =>
      a !== featured &&
      !(quiet && a.kind === "follow_up" && a.application_id === quiet.application_id && a.due_on <= today),
  );
}

function DoFirst({ title, children, action }: { title: string; children: ReactNode; action: ReactNode }) {
  return (
    <section className="next row-between" aria-label="Do this first">
      <div>
        <div className="next-lead">Do this first</div>
        <h2>{title}</h2>
        <p>{children}</p>
      </div>
      {action}
    </section>
  );
}

function joinWords(words: string[]): string {
  return words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

export function OverviewPage() {
  const me = useMe();
  const today = localToday();
  const summary = useSummary();
  const entries = useEntries();
  const sources = useSources();
  const ai = useAiSettings();
  const followUps = useQuiet();
  const agendaQuery = useAgenda(today, 7);
  const tracker = useTrackerSummary(today);
  const matches = usePostings("matches");
  const reminders = useReminderActions();
  const [noteFor, setNoteFor] = useState<FollowUpItem | null>(null);

  const agenda = (agendaQuery.data ?? []).filter((a) => !reminders.isGone(a.id));
  const quiet = followUps.data ?? [];
  const fresh = worthALook(matches.data?.items ?? []);
  const matchTotal = matches.data?.counts.matches ?? 0;
  // Nothing may read as "all clear" before the answers are in.
  const parts = [agendaQuery, followUps, matches];
  const loading = parts.some((q) => q.isPending);
  const missing = parts.some((q) => q.isError && !q.data);
  const setupFailed = [summary, sources].find((q) => q.isError && !q.data);
  const sentence = loading
    ? "Checking what's due..."
    : missing && !agenda.length && !quiet.length && !fresh.length
      ? "Some of this page couldn't be loaded."
      : todaySentence(agenda, quiet.length, fresh.length, today);
  const drafts = summary.data?.needs_review ?? 0;
  const firstDraft = entries.data?.find((e) => !e.verified);
  const draftsTo = firstDraft ? `/vault/${sectionOf(firstDraft, entries.data ?? [])}` : "/vault/experience";
  const failing = (sources.data ?? []).filter((s) => s.enabled && s.last_status === "error");
  const verified = summary.data ? Object.values(summary.data.kinds).reduce((n, k) => n + k.verified, 0) : 1;

  // What a new account still has to do. The first two come first, the rest can wait.
  const steps = [
    {
      name: "your experience",
      left: Boolean(summary.data) && verified === 0,
      needed: true,
      title: "Add your experience",
      body: "Import your resume, or add roles by hand. Scores and resumes are built from it.",
      to: "/vault",
      action: "Open your vault",
    },
    {
      name: "job sources",
      left: sources.data?.length === 0,
      needed: true,
      title: "Tell CareerLine where to look",
      body: "Add your job alert emails, a search engine, or companies you like.",
      to: "/jobs/sources",
      action: "Add a source",
    },
    { name: "two-step sign-in", left: me.data?.mfa_enabled === false, to: "/settings/security" },
    { name: "AI", left: ai.data?.provider === "none", to: "/settings/ai" },
  ].filter((s) => s.left);

  const topFailing = failing[0] ?? null;
  const topQuiet = topFailing ? null : (quiet[0] ?? null);
  const topDue = topFailing || topQuiet ? null : (agenda.find((d) => d.due_on <= today) ?? null);
  const topStep = topFailing || topQuiet || topDue ? null : (steps.find((s) => s.needed) ?? null);
  const setupLeft = steps.filter((s) => s !== topStep);
  const week = restOfWeek(agenda, topQuiet, topDue, today);
  const applied = topQuiet?.stage === "applied";

  return (
    <div className="page">
      <PageHead
        inBar
        title={greeting(me.data?.display_name)}
        sub={sentence}
        actions={
          <Menu
            label="Add"
            className="btn btn-secondary"
            items={[
              { label: "Add a job", to: "/jobs/matches?add=1" },
              { label: "Add an application", to: "/tracker/board?add=1" },
              { label: "Add a reminder", to: "/tracker/agenda?add=1" },
              { label: "Add to Career Vault", to: "/vault/experience?add=1" },
              { label: "Import a resume", to: "/vault/imports" },
            ]}
          >
            <PlusIcon />
            Add
          </Menu>
        }
      />

      <StaleNotice query={[...parts, summary, sources, tracker]} />
      {setupFailed ? (
        <LoadError
          title="Your vault or your sources couldn't be loaded."
          error={setupFailed.error}
          onRetry={setupFailed.refetch}
        />
      ) : null}
      <div className="with-side today">
        <div className="stack-lg">
          {topFailing ? (
            <DoFirst
              title={failing.length === 1 ? `${topFailing.name} isn't working` : `${failing.length} job sources aren't working`}
              action={
                <Link className="btn btn-primary" to="/jobs/sources">
                  Fix it
                </Link>
              }
            >
              {topFailing.last_error || "No new jobs are coming in from it."}
            </DoFirst>
          ) : topQuiet ? (
            <DoFirst
              title={`Follow up with ${topQuiet.company || topQuiet.title}`}
              action={<Button onClick={() => setNoteFor(topQuiet)}>Draft the note</Button>}
            >
              {applied
                ? `You applied for ${topQuiet.title} ${topQuiet.days_quiet} days ago and haven't heard back.`
                : `${topQuiet.title} has been quiet for ${topQuiet.days_quiet} days.`}
            </DoFirst>
          ) : topDue ? (
            <DoFirst
              title={agendaTitle(topDue)}
              action={
                topDue.application_id ? (
                  <Link className="btn btn-primary" to={`/tracker/applications/${topDue.application_id}`}>
                    Open
                  </Link>
                ) : (
                  <Button busy={reminders.busy} onClick={() => reminders.setDone(topDue)}>
                    Mark done
                  </Button>
                )
              }
            >
              {[topDue.application_title, topDue.company, topDue.due_on === today ? "due today" : dueInWords(topDue, today)]
                .filter(Boolean)
                .join(", ")}
            </DoFirst>
          ) : topStep ? (
            <DoFirst
              title={topStep.title!}
              action={
                <Link className="btn btn-primary" to={topStep.to}>
                  {topStep.action}
                </Link>
              }
            >
              {topStep.body}
            </DoFirst>
          ) : null}

          <section aria-label="This week">
            <div className="row-between">
              <h2>This week</h2>
              <Link to="/tracker/agenda" className="small strong">
                Open agenda
              </Link>
            </div>
            {agendaQuery.isPending ? (
              <Placeholder label="Loading this week" />
            ) : !agendaQuery.data ? (
              <LoadError error={agendaQuery.error} onRetry={agendaQuery.refetch} />
            ) : week.length ? (
              <ul className="rows">
                {week.slice(0, WEEK_LIMIT).map((item) => (
                  <AgendaRow key={`${item.source}-${item.id}`} item={item} today={today} compact />
                ))}
              </ul>
            ) : (
              <p className="muted today-none">Nothing {topQuiet || topDue ? "else " : ""}due in the next 7 days.</p>
            )}
            {week.length > WEEK_LIMIT ? (
              <p className="muted small">{week.length - WEEK_LIMIT} more in the agenda.</p>
            ) : null}
          </section>

          {tracker.isError && !tracker.data ? <LoadError error={tracker.error} onRetry={tracker.refetch} /> : null}
          {tracker.data && tracker.data.open_total > 0 ? (
            <section aria-label="Your pipeline">
              <h2>Your pipeline</h2>
              <div className="stats pipeline">
                {OPEN_STAGES.map((s) => (
                  <Link key={s} to="/tracker/board">
                    <span className="big num">{tracker.data.stages[s] ?? 0}</span>
                    <span className="muted small">{STAGE_LABEL[s]}</span>
                  </Link>
                ))}
              </div>
            </section>
          ) : null}
        </div>

        <aside className="stack-lg" aria-label="Matches and waiting items">
          <section aria-label="New matches">
            <div className="row-between">
              <h2>New matches</h2>
              {matchTotal ? (
                <Link to="/jobs/matches" className="small strong">
                  See all {matchTotal}
                </Link>
              ) : null}
            </div>
            {matches.isPending ? <Placeholder label="Loading matches" /> : null}
            {matches.isError && !matches.data ? <LoadError error={matches.error} onRetry={matches.refetch} /> : null}
            {matches.data && !fresh.length ? (
              <p className="muted today-none">
                {matchTotal ? "No strong or possible matches right now." : "No matches yet. They show up here once a source is on."}
              </p>
            ) : null}
            <ul className="rows">
              {fresh.map((p) => (
                <li key={p.id}>
                  <FitBadge score={p.score?.score} limited={isLimited(p)} />
                  <div className="grow">
                    <Link to={`/jobs/postings/${p.id}`} className="row-title">
                      {p.title}
                    </Link>
                    <div className="muted small">{p.company}</div>
                    <div className="muted small">{formatPay(p) || "No pay posted"}</div>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          {drafts > 0 || setupLeft.length ? (
            <section aria-label="Also waiting">
              <h2>Also waiting</h2>
              <ul className="rows">
                {drafts > 0 ? (
                  <li>
                    <div className="grow">
                      <div className="row-title">
                        {drafts} vault draft{drafts === 1 ? "" : "s"} to check
                      </div>
                      <div className="muted small">
                        {firstDraft?.kind === "skill"
                          ? `Is ${entryTitle(firstDraft)} one of your skills?`
                          : firstDraft && drafts === 1
                            ? draftClaim(firstDraft)
                            : "Nothing uses them until you say they're true"}
                      </div>
                    </div>
                    <Link className="btn btn-secondary btn-sm" to={draftsTo}>
                      {drafts === 1 ? "Check it" : "Check them"}
                    </Link>
                  </li>
                ) : null}
                {setupLeft[0] ? (
                  <li>
                    <div className="grow">
                      <div className="row-title">Finish setting up</div>
                      <div className="muted small">
                        {(() => {
                          const names = joinWords(setupLeft.map((s) => s.name));
                          return `${names.charAt(0).toUpperCase()}${names.slice(1)} ${setupLeft.length === 1 && names !== "job sources" ? "is" : "are"} off`;
                        })()}
                      </div>
                    </div>
                    <Link className="btn btn-secondary btn-sm" to={setupLeft[0].to}>
                      Continue
                    </Link>
                  </li>
                ) : null}
              </ul>
            </section>
          ) : null}
        </aside>
      </div>
      <FollowUpDrawer item={noteFor} onClose={() => setNoteFor(null)} />
    </div>
  );
}
