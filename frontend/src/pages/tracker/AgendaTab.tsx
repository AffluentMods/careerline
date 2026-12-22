// SPDX-License-Identifier: Apache-2.0
import { Link } from "react-router-dom";
import { ChevronDownIcon, FlagIcon } from "../../components/icons";
import { Menu } from "../../components/Menu";
import { FullPageLoader, Notice, TaskCheck } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import {
  addDays,
  agendaGroup,
  dueInWords,
  formatDay,
  isPressing,
  formatDue,
  localToday,
  useAgenda,
  useTrackerMutations,
  type AgendaGroup,
  type AgendaItem,
} from "../../lib/tracker";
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

/** What to do, in words. Deadlines arrive with a label in front of the job's title. */
export function agendaTitle(item: AgendaItem): string {
  if (item.source === "application_deadline") return `Apply for ${item.application_title}`;
  if (item.source === "offer_deadline") return `Decide on the ${item.application_title} offer`;
  return item.title;
}

/** "Due today", "Apply by Dec 29", "Sunday". */
export function agendaDue(item: AgendaItem, today: string): string {
  if (item.due_on === today && !item.due_time) return "Due today";
  if (item.source === "application_deadline" && item.due_on > today) return `Apply by ${dueInWords(item, today)}`;
  return formatDue(item, today);
}

export function AgendaTab() {
  const today = localToday();
  const agenda = useAgenda(today, 60);
  if (agenda.isPending) return <FullPageLoader />;
  if (agenda.isError) return <Notice>{errorMessage(agenda.error)}</Notice>;
  const groups = groupAgenda(agenda.data, today);

  return (
    <div className="with-side agenda">
      <div className="stack-lg">
        {groups.length === 0 ? (
          <p className="muted">Nothing due in the next 60 days. Reminders and deadlines you add show up here.</p>
        ) : (
          groups.map(([group, items]) => (
            <section key={group} aria-label={GROUP_LABEL[group]}>
              <h2>{GROUP_LABEL[group]}</h2>
              <ul className="rows">
                {items.map((item) => (
                  <AgendaRow key={`${item.source}-${item.id}`} item={item} today={today} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
      <aside className="panel" aria-label="Gone quiet">
        <h2>Gone quiet</h2>
        <p className="muted small">No news in 10 days or more. We draft the note, you send it.</p>
        <FollowUpsList />
      </aside>
    </div>
  );
}

/** One dated thing to do. `compact` leaves out the buttons, for Today. */
export function AgendaRow({ item, today, compact }: { item: AgendaItem; today: string; compact?: boolean }) {
  const m = useTrackerMutations();
  const reminder = item.source === "reminder";
  const pressing = isPressing(item, today);
  const from = item.due_on < today ? today : item.due_on;
  const later = [1, 3, 7].map((n) => addDays(from, n));
  const title = agendaTitle(item);
  // A deadline's title already names the job.
  const place =
    [reminder || item.source === "referral_follow_up" ? item.application_title : "", item.company].filter(Boolean).join(", ") ||
    item.contact_name;

  return (
    <li>
      {reminder ? (
        <TaskCheck title={item.title} onDone={() => m.updateReminder.mutate({ id: item.id, body: { done: true } })} />
      ) : (
        <span className="flag-mark">
          <FlagIcon />
        </span>
      )}
      <div className="grow">
        {item.application_id ? (
          <Link to={`/tracker/applications/${item.application_id}`} className="row-title">
            {title}
          </Link>
        ) : (
          <span className="row-title">{title}</span>
        )}
        {place ? <div className="muted small">{place}</div> : null}
      </div>
      <span className={`agenda-due ${pressing ? "due" : "muted"}`}>{agendaDue(item, today)}</span>
      {compact ? null : reminder ? (
        <Menu
          label={`Move to another day: ${item.title}`}
          className="btn btn-secondary btn-sm"
          items={later.map((day) => ({
            label: formatDay(day, today),
            onSelect: () => m.updateReminder.mutate({ id: item.id, body: { due_on: day } }),
          }))}
        >
          Move to
          <ChevronDownIcon />
        </Menu>
      ) : item.application_id ? (
        <Link
          className="btn btn-secondary btn-sm"
          to={`/tracker/applications/${item.application_id}`}
          aria-label={`Open ${item.application_title}`}
        >
          Open
        </Link>
      ) : null}
    </li>
  );
}
