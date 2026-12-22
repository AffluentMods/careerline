// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { CheckIcon, FlagIcon, PlusIcon } from "../../components/icons";
import { Button, Field, FullPageLoader, Notice, SelectField, SlideDrawer } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import {
  addDays,
  agendaGroup,
  formatDue,
  localToday,
  useAgenda,
  useApplications,
  useTrackerMutations,
  type AgendaGroup,
  type AgendaItem,
  type ReminderKind,
} from "../../lib/tracker";
import { REMINDER_KINDS } from "./ApplicationPage";
import { FollowUpsList } from "./FollowUps";

const GROUP_LABEL: Record<AgendaGroup, string> = {
  overdue: "Overdue",
  today: "Today",
  week: "Next 7 days",
  later: "Later",
};

export function groupAgenda(items: AgendaItem[], today: string): [AgendaGroup, AgendaItem[]][] {
  const groups: Record<AgendaGroup, AgendaItem[]> = { overdue: [], today: [], week: [], later: [] };
  for (const item of items) groups[agendaGroup(item.due_on, today)].push(item);
  return (Object.keys(groups) as AgendaGroup[]).filter((g) => groups[g].length).map((g) => [g, groups[g]]);
}

export function AgendaTab() {
  const today = localToday();
  const agenda = useAgenda(today, 60);
  const apps = useApplications();
  const m = useTrackerMutations();
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<ReminderKind>("task");
  const [due, setDue] = useState(today);
  const [time, setTime] = useState("");
  const [appId, setAppId] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await m.addReminder.mutateAsync({
        title: title.trim(),
        kind,
        due_on: due,
        due_time: time || null,
        application_id: appId || null,
      });
      setTitle("");
      setTime("");
      setAdding(false);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (agenda.isPending) return <FullPageLoader />;
  if (agenda.isError) return <Notice>{errorMessage(agenda.error)}</Notice>;
  const groups = groupAgenda(agenda.data, today);

  return (
    <section className="today-grid" aria-label="Agenda">
      <div className="today-main">
        <div className="row-between">
          <div />
          <Button variant="primary" size="sm" onClick={() => setAdding(true)}>
            <PlusIcon />
            Add reminder
          </Button>
        </div>

        {groups.length === 0 ? (
          <div className="empty">
            <p>Nothing due in the next 60 days. Reminders and deadlines you add show up here.</p>
          </div>
        ) : (
          groups.map(([group, items]) => (
            <section key={group} className="today-section" aria-label={GROUP_LABEL[group]}>
              <h2>{GROUP_LABEL[group]}</h2>
              <ul className="rows-list" style={{ marginTop: 6 }}>
                {items.map((item) => (
                  <AgendaRow key={`${item.source}-${item.id}`} item={item} today={today} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>

      <aside className="today-rail" aria-label="Follow up">
        <div className="panel-box stack-sm">
          <h2>Gone quiet</h2>
          <p className="muted small">No news in 10 days or more. We draft the note, you send it.</p>
          <FollowUpsList />
        </div>
      </aside>

      <SlideDrawer open={adding} title="Add reminder" onClose={() => setAdding(false)}>
        <form className="stack" onSubmit={submit}>
          <Field
            label="What to do"
            required
            maxLength={200}
            placeholder="Follow up with recruiter"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <div className="form-grid">
            <SelectField
              label="Type"
              value={kind}
              options={REMINDER_KINDS}
              onChange={(e) => setKind(e.target.value as ReminderKind)}
            />
            <Field label="Due date" type="date" required value={due} onChange={(e) => setDue(e.target.value)} />
            <Field label="Time (optional)" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
            <SelectField
              label="Application (optional)"
              value={appId}
              placeholder="None"
              options={(apps.data ?? []).map((a) => ({
                value: a.id,
                label: a.company ? `${a.title} (${a.company})` : a.title,
              }))}
              onChange={(e) => setAppId(e.target.value)}
            />
          </div>
          {error ? <Notice>{error}</Notice> : null}
          <div className="row">
            <Button type="submit" busy={m.addReminder.isPending}>
              Add reminder
            </Button>
            <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </div>
        </form>
      </SlideDrawer>
    </section>
  );
}

export function AgendaRow({ item, today, compact }: { item: AgendaItem; today: string; compact?: boolean }) {
  const m = useTrackerMutations();
  const reminder = item.source === "reminder";
  const overdue = item.due_on <= today;
  return (
    <li className="today-week-row">
      {reminder ? (
        <button
          type="button"
          className="check-circle"
          aria-label={`Mark "${item.title}" done`}
          onClick={() => m.updateReminder.mutate({ id: item.id, body: { done: true } })}
        >
          <CheckIcon />
        </button>
      ) : (
        <span className="today-flag" aria-hidden="true">
          <FlagIcon />
        </span>
      )}
      <div className="today-week-text">
        <div className="row-title">{item.title}</div>
        <div className="muted small">
          {item.application_id && item.application_title ? (
            <Link to={`/tracker/applications/${item.application_id}`}>
              {item.application_title}
              {item.company ? `, ${item.company}` : ""}
            </Link>
          ) : (
            item.company || ""
          )}
        </div>
      </div>
      <span className={`small${overdue ? " text-danger" : " muted"}`} style={{ whiteSpace: "nowrap" }}>
        {formatDue(item, today)}
      </span>
      {!compact ? (
        reminder ? (
          <div className="row" style={{ gap: 4 }}>
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                m.updateReminder.mutate({
                  id: item.id,
                  body: { due_on: addDays(item.due_on < today ? today : item.due_on, 1) },
                })
              }
            >
              +1 day
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                m.updateReminder.mutate({
                  id: item.id,
                  body: { due_on: addDays(item.due_on < today ? today : item.due_on, 7) },
                })
              }
            >
              +1 week
            </Button>
          </div>
        ) : item.application_id ? (
          <Link className="btn btn-secondary btn-sm" to={`/tracker/applications/${item.application_id}`}>
            Open
          </Link>
        ) : null
      ) : null}
    </li>
  );
}
