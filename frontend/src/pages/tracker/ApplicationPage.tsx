// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { LoadError, StaleNotice } from "../../components/Load";
import { Menu } from "../../components/Menu";
import { PageHead } from "../../components/PageHead";
import { ReadyRows } from "../../components/ReadyRows";
import { Button, Checkbox, ConfirmRow, FullPageLoader, Notice, SlideDrawer } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { useQuiet } from "../../lib/followups";
import { webHref } from "../../lib/links";
import { useReady } from "../../lib/ready";
import { useReminderActions } from "../../lib/reminders";
import {
  CLOSED_STAGES,
  dueInWords,
  formatDate,
  formatDue,
  formatMoney,
  formatPay,
  localDate,
  localToday,
  OPEN_STAGES,
  ROLE_LABEL,
  sentenceCase,
  STAGE_LABEL,
  stageDates,
  useApplication,
  useTrackerMutations,
  WORK_MODE_LABEL,
  type ApplicationDetail,
  type Reminder,
} from "../../lib/tracker";
import { ApplicationForm } from "./ApplicationForm";
import { MoveMenu, useStageMove } from "./Board";
import { FollowUpDrawer } from "./FollowUps";
import { OfferForm } from "./OfferForm";
import { PeoplePanel } from "./PeoplePanel";
import { ReminderForm } from "./ReminderForm";
import { FileRow, Timeline, type EntryKind } from "./Timeline";

export function ApplicationPage() {
  const { id = "" } = useParams();
  const detail = useApplication(id);
  if (detail.isPending) return <FullPageLoader />;
  if (!detail.data) {
    return (
      <div className="page">
        <Link to="/tracker/board" className="back-link">
          Back to tracker
        </Link>
        <LoadError error={detail.error} onRetry={detail.refetch} />
      </div>
    );
  }
  return <ApplicationView key={id} detail={detail.data} notice={<StaleNotice query={detail} />} />;
}

/** The stages in order, each with the day it was reached. */
export function StagePath({ detail }: { detail: Pick<ApplicationDetail, "application" | "events"> }) {
  const { stage, stage_changed_at } = detail.application;
  const closed = CLOSED_STAGES.includes(stage);
  const dates = stageDates(detail);
  const at = closed ? OPEN_STAGES.length : OPEN_STAGES.indexOf(stage);
  const steps = [
    ...OPEN_STAGES.map((s) => ({ label: STAGE_LABEL[s], date: dates[s] })),
    { label: closed ? STAGE_LABEL[stage] : "Decision", date: undefined },
  ];
  return (
    <ol className="stage-path" aria-label="Application progress">
      {steps.map((s, i) => {
        // A closed job may never have reached the later stages.
        const passed = i < at && (!closed || i === 0 || Boolean(s.date));
        return (
          <li
            key={s.label}
            className={i === at ? "is-current" : passed ? "is-done" : undefined}
            aria-current={i === at ? "step" : undefined}
          >
            <span>{s.label}</span>
            {i === at ? (
              <span className="small">
                {closed ? "" : "since "}
                {formatDate(localDate(stage_changed_at))}
              </span>
            ) : passed && s.date ? (
              <span className="small">{formatDate(s.date)}</span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

export function nextReminder(reminders: Reminder[]): Reminder | null {
  const key = (r: Reminder) => `${r.due_on}T${r.due_time ?? "99:99"}`;
  return reminders.filter((r) => !r.done_at).sort((a, b) => key(a).localeCompare(key(b)))[0] ?? null;
}

type Panel = "description" | "edit" | "people" | "reminders" | "offer" | "files";

function ApplicationView({ detail, notice }: { detail: ApplicationDetail; notice: ReactNode }) {
  const app = detail.application;
  const m = useTrackerMutations();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const [params, setParams] = useSearchParams();
  const { move, notes } = useStageMove();
  const [openPanel, setOpenPanel] = useState<Panel | null>(null);
  const [openEntry, setOpenEntry] = useState<EntryKind | null>(null);
  const [deleting, setDeleting] = useState(false);
  const side = useRef<HTMLElement>(null);

  // Links from search and the list open a form through the address.
  const panel = openPanel ?? (params.get("edit") === "1" ? "edit" : null);
  const adding = openEntry ?? (params.get("add") === "note" ? "note" : null);
  const clearParams = () => {
    if (params.has("add") || params.has("edit")) setParams({}, { replace: true });
  };
  const setPanel = (next: Panel | null) => {
    setOpenPanel(next);
    clearParams();
  };
  const setAdding = (next: EntryKind | null) => {
    setOpenEntry(next);
    clearParams();
  };

  useEffect(() => {
    if (hash === "#for-this-job") side.current?.scrollIntoView?.({ block: "start" });
  }, [hash]);

  const close = () => setPanel(null);
  const facts = [
    app.company,
    app.location,
    app.work_mode && !app.location.toLowerCase().includes(WORK_MODE_LABEL[app.work_mode].toLowerCase())
      ? app.location
        ? WORK_MODE_LABEL[app.work_mode].toLowerCase()
        : WORK_MODE_LABEL[app.work_mode]
      : "",
    formatPay(app),
  ];

  return (
    <div className="page">
      <PageHead
        back={{ to: "/tracker/board", label: "Back to tracker" }}
        title={app.title}
        sub={facts.filter(Boolean).join(", ")}
        actions={
          <>
            {app.description || app.job_url ? (
              <Button variant="ghost" onClick={() => setPanel("description")}>
                Job description
              </Button>
            ) : null}
            <MoveMenu
              app={app}
              button
              onMove={(stage) => {
                void move(app, stage);
                if (stage === "offer" && !detail.offer) setPanel("offer");
              }}
            />
            <Menu
              label="Edit or delete application"
              items={[
                { label: "Edit", onSelect: () => setPanel("edit") },
                ...(app.job_url ? [{ label: "Open the posting", href: webHref(app.job_url) }] : []),
                { label: "Delete", danger: true, onSelect: () => setDeleting(true) },
              ]}
            />
          </>
        }
      />
      <StagePath detail={detail} />
      <div className="stack app-notes">
        {notice}
        {notes}
        {deleting ? (
          <ConfirmRow
            action="Delete application"
            busy={m.deleteApplication.isPending}
            onCancel={() => setDeleting(false)}
            onConfirm={async () => {
              try {
                await m.deleteApplication.mutateAsync(app.id);
                navigate("/tracker/board");
              } catch {
                // shown below
              }
            }}
          >
            Delete this application with its timeline, files, reminders and offer? Contacts are kept.
          </ConfirmRow>
        ) : null}
        {m.deleteApplication.error ? <Notice>{errorMessage(m.deleteApplication.error)}</Notice> : null}
      </div>

      <div className="with-side">
        <div className="stack-lg">
          <NextStep detail={detail} onOffer={() => setPanel("offer")} />
          <Timeline detail={detail} adding={adding} onAdding={setAdding} />
        </div>
        <aside ref={side} id="for-this-job" aria-label="For this job">
          <h2>For this job</h2>
          <ul className="rows">
            <ReadyRows applicationId={app.id} />
            <SideRow
              name="People"
              text={
                [
                  ...detail.contacts.map((c) => `${c.contact.name}, ${ROLE_LABEL[c.role].toLowerCase()}`),
                  ...detail.referrals.map((r) => `${r.contact_name}, referral`),
                ].join("; ") || "Nobody added"
              }
              empty={!detail.contacts.length && !detail.referrals.length}
              onOpen={() => setPanel("people")}
            />
            <SideRow
              name="Reminders"
              text={remindersText(detail.reminders)}
              empty={!detail.reminders.length}
              onOpen={() => setPanel("reminders")}
            />
            <SideRow
              name="Offer"
              text={detail.offer ? `${formatMoney(detail.offer.annual_cents, detail.offer.currency)} a year` : "Not yet"}
              empty={!detail.offer}
              onOpen={() => setPanel("offer")}
            />
            {detail.attachments.length ? (
              <SideRow
                name="Files"
                text={`${detail.attachments.length} file${detail.attachments.length === 1 ? "" : "s"}`}
                onOpen={() => setPanel("files")}
              />
            ) : null}
            <SideRow name="Details" text={detailsText(detail)} action="Edit" onOpen={() => setPanel("edit")} />
          </ul>
        </aside>
      </div>

      <SlideDrawer
        open={panel === "description"}
        wide
        title="Job description"
        subtitle={[app.title, app.company].filter(Boolean).join(", ")}
        onClose={close}
      >
        {app.job_url ? (
          <a href={webHref(app.job_url)} target="_blank" rel="noopener noreferrer">
            Open the posting
          </a>
        ) : null}
        {/* Pasted text from elsewhere: always shown as plain text. */}
        <pre className="plain-text">{app.description || "No description was saved."}</pre>
      </SlideDrawer>
      <SlideDrawer open={panel === "edit"} title="Edit application" onClose={close}>
        <ApplicationForm
          initial={app}
          submitLabel="Save application"
          onCancel={close}
          onSubmit={(body) => m.updateApplication.mutateAsync({ id: app.id, body })}
          onSaved={close}
        />
      </SlideDrawer>
      <SlideDrawer open={panel === "people"} title="People" subtitle={app.title} onClose={close}>
        <PeoplePanel detail={detail} />
      </SlideDrawer>
      <SlideDrawer open={panel === "reminders"} title="Reminders" subtitle={app.title} onClose={close}>
        <RemindersPanel detail={detail} />
      </SlideDrawer>
      <SlideDrawer
        open={panel === "offer"}
        title={detail.offer ? "Edit offer" : "Add offer"}
        subtitle={[app.title, app.company].filter(Boolean).join(", ")}
        onClose={close}
      >
        {detail.offer ? <Link to="/tracker/offers">Compare offers</Link> : null}
        <OfferForm
          applicationId={app.id}
          initial={detail.offer}
          defaultCurrency={app.currency}
          onCancel={close}
          onSubmit={(body) => m.saveOffer.mutateAsync({ applicationId: app.id, body })}
        />
      </SlideDrawer>
      <SlideDrawer open={panel === "files"} title="Files" subtitle="Encrypted on your server." onClose={close}>
        <ul className="rows tight">
          {detail.attachments.map((f) => (
            <FileRow key={f.id} file={f} />
          ))}
        </ul>
      </SlideDrawer>
    </div>
  );
}

function SideRow({
  name,
  text,
  empty,
  action = empty ? "Add" : "Open",
  onOpen,
}: {
  name: string;
  text: ReactNode;
  empty?: boolean;
  action?: string;
  onOpen: () => void;
}) {
  return (
    <li>
      <div className="grow">
        <div className="row-title">{name}</div>
        <div className="muted small">{text}</div>
      </div>
      <Button variant="secondary" size="sm" aria-label={`${action} ${name.toLowerCase()}`} onClick={onOpen}>
        {action}
      </Button>
    </li>
  );
}

function remindersText(reminders: Reminder[]): string {
  const next = nextReminder(reminders);
  if (!next) return reminders.length ? "All done" : "Nothing planned";
  const open = reminders.filter((r) => !r.done_at).length;
  return `${open === 1 ? "1 open" : `${open} open`}, next ${dueInWords(next)}`;
}

function detailsText({ application: a }: ApplicationDetail): string {
  const parts = [
    a.applied_on ? `applied ${formatDate(a.applied_on)}` : "",
    a.deadline ? `apply by ${formatDate(a.deadline)}` : "",
    a.source ? `found via ${a.source}` : "",
    a.priority === "normal" ? "" : `${a.priority} priority`,
  ].filter(Boolean);
  return parts.length ? sentenceCase(parts.join(", ")) : "Pay, place, link and dates";
}

/** The one thing to do next: a reminder, a follow-up, or what the stage calls for. */
function NextStep({ detail, onOffer }: { detail: ApplicationDetail; onOffer: () => void }) {
  const app = detail.application;
  const reminders = useReminderActions();
  const ready = useReady({ applicationId: app.id });
  const quiet = useQuiet().data?.find((q) => q.application_id === app.id) ?? null;
  const [writing, setWriting] = useState(false);
  if (CLOSED_STAGES.includes(app.stage)) return null;

  const reminder = nextReminder(detail.reminders.filter((r) => !reminders.isGone(r.id)));
  const prep = ready.items.find((i) => i.key === "prep")!;
  const done = reminder ? (
    <Button variant="secondary" busy={reminders.busy} onClick={() => reminders.setDone(reminder)}>
      Mark done
    </Button>
  ) : null;
  const interviewing = reminder?.kind === "interview" || (!reminder && app.stage === "interviewing");

  let title = reminder?.title ?? "";
  let text = reminder ? formatDue(reminder) : "";
  let action: ReactNode = null;
  if (interviewing) {
    title ||= prep.to ? "Go over your interview questions" : "Get ready for the interview";
    text ||= prep.detail;
    action = prep.to ? (
      <Link className="btn btn-primary" to={prep.to}>
        Open prep
      </Link>
    ) : (
      <Button busy={prep.busy} onClick={() => void prep.make("rules")}>
        Prepare questions
      </Button>
    );
  } else if (quiet && (!reminder || (reminder.kind === "follow_up" && reminder.due_on <= localToday()))) {
    title ||= `Follow up with ${app.company || "them"}`;
    text ||= `Quiet for ${quiet.days_quiet} days`;
    action = <Button onClick={() => setWriting(true)}>Draft the note</Button>;
  } else if (!reminder && app.stage === "offer") {
    const by = detail.offer?.deadline;
    title = detail.offer ? "Decide on the offer" : "Write down the offer";
    text = detail.offer ? (by ? `By ${dueInWords({ due_on: by, due_time: null })}` : "No date set") : "Pay, time off, and when they need an answer";
    action = <Button onClick={onOffer}>{detail.offer ? "Open offer" : "Add offer details"}</Button>;
  } else if (!reminder && app.stage === "saved") {
    const resume = ready.items[0]!;
    title = "Apply";
    text = app.deadline ? `By ${dueInWords({ due_on: app.deadline, due_time: null })}` : "Start with a resume written for this job";
    action = resume.to ? (
      <Link className="btn btn-primary" to={resume.to}>
        Open resume
      </Link>
    ) : (
      <Button busy={resume.busy} onClick={() => void resume.make("rules")}>
        Write a resume
      </Button>
    );
  } else if (!reminder) {
    return null;
  }

  return (
    <section className="next row-between" aria-label="Next step">
      <div>
        <div className="next-lead">Next step</div>
        <h2>{title}</h2>
        <p>{text}</p>
        {ready.error ? <p className="text-danger">{errorMessage(ready.error)}</p> : null}
      </div>
      <div className="row next-actions">
        {done}
        {action}
      </div>
      <FollowUpDrawer item={writing ? quiet : null} onClose={() => setWriting(false)} />
    </section>
  );
}

function RemindersPanel({ detail }: { detail: ApplicationDetail }) {
  const actions = useReminderActions();
  const today = localToday();
  const [adding, setAdding] = useState(!detail.reminders.length);
  const [editing, setEditing] = useState<string | null>(null);
  const reminders = detail.reminders.filter((r) => !actions.isGone(r.id));
  return (
    <>
      {reminders.length ? (
        <ul className="rows tight">
          {reminders.map((r) =>
            editing === r.id ? (
              <li key={r.id}>
                <div className="grow panel">
                  <ReminderForm applicationId={detail.application.id} reminder={r} onDone={() => setEditing(null)} />
                </div>
              </li>
            ) : (
              <li key={r.id}>
                <div className="grow">
                  <Checkbox
                    checked={Boolean(r.done_at)}
                    onChange={(e) => actions.setDone(r, e.target.checked)}
                    label={r.title}
                    hint={r.done_at ? "Done" : formatDue(r, today)}
                  />
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Edit reminder ${r.title}`}
                  onClick={() => setEditing(r.id)}
                >
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Delete reminder ${r.title}`}
                  onClick={() => actions.remove(r)}
                >
                  Delete
                </Button>
              </li>
            ),
          )}
        </ul>
      ) : null}
      {adding ? (
        <ReminderForm applicationId={detail.application.id} onDone={() => setAdding(false)} />
      ) : (
        <div>
          <Button variant="secondary" onClick={() => setAdding(true)}>
            Add reminder
          </Button>
        </div>
      )}
    </>
  );
}
