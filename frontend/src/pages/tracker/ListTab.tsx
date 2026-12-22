// SPDX-License-Identifier: Apache-2.0
import { useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDownIcon, ChevronRightIcon } from "../../components/icons";
import { Menu } from "../../components/Menu";
import { ConfirmRow, Notice, SearchField } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import {
  CLOSED_STAGES,
  dueInWords,
  formatDue,
  formatPay,
  localToday,
  nextStep,
  STAGE_LABEL,
  STAGES,
  useTrackerMutations,
  type ApplicationSummary,
  type Stage,
} from "../../lib/tracker";
import { stageItems, useStageMove } from "./Board";

export type SortKey = "company" | "title" | "stage" | "applied_on" | "last_activity_at" | "next_due";

export function sortApplications(apps: ApplicationSummary[], key: SortKey, asc: boolean): ApplicationSummary[] {
  const value = (a: ApplicationSummary): string => {
    switch (key) {
      case "stage":
        return String(STAGES.indexOf(a.stage)).padStart(2, "0");
      case "next_due":
        return a.next_due ? `${a.next_due.due_on}T${a.next_due.due_time ?? "99:99"}` : "9999-12-31T99:99";
      case "applied_on":
        return a.applied_on ?? "";
      default:
        return String(a[key] ?? "").toLowerCase();
    }
  };
  const sorted = [...apps].sort((a, b) => value(a).localeCompare(value(b)));
  return asc ? sorted : sorted.reverse();
}

const SORTS: { key: SortKey; label: string; asc: boolean }[] = [
  { key: "next_due", label: "Due soonest first", asc: true },
  { key: "last_activity_at", label: "Latest activity first", asc: false },
  { key: "applied_on", label: "Latest applied first", asc: false },
  { key: "stage", label: "By stage", asc: true },
  { key: "title", label: "By job title", asc: true },
  { key: "company", label: "By company", asc: true },
];

/** "2 rejected, 1 withdrawn" */
export function closedSummary(apps: ApplicationSummary[]): string {
  return CLOSED_STAGES.map((s) => ({ s, n: apps.filter((a) => a.stage === s).length }))
    .filter((x) => x.n)
    .map((x) => `${x.n} ${STAGE_LABEL[x.s].toLowerCase()}`)
    .join(", ");
}

export function ListTab({ apps }: { apps: ApplicationSummary[] }) {
  const [stage, setStage] = useState<Stage | "">("");
  const [q, setQ] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("next_due");
  const [unfolded, setUnfolded] = useState(false);
  const { move, notes } = useStageMove();

  const needle = q.trim().toLowerCase();
  const sort = SORTS.find((s) => s.key === sortKey)!;
  const shown = sortApplications(
    apps.filter(
      (a) =>
        (!stage || a.stage === stage) && `${a.title} ${a.company} ${a.location}`.toLowerCase().includes(needle),
    ),
    sort.key,
    sort.asc,
  );
  const active = shown.filter((a) => !CLOSED_STAGES.includes(a.stage));
  const closed = shown.filter((a) => CLOSED_STAGES.includes(a.stage));
  // Someone looking for a closed one shouldn't have to unfold it too.
  const showClosed = unfolded || Boolean(needle) || Boolean(stage && CLOSED_STAGES.includes(stage));
  const row = (a: ApplicationSummary) => <ListRow key={a.id} app={a} onMove={(s) => void move(a, s)} />;

  return (
    <>
      {notes}
      <div className="list-tools">
        <SearchField label="Search applications" placeholder="Title, company or place" value={q} onChange={setQ} />
        <select aria-label="Stage" value={stage} onChange={(e) => setStage(e.target.value as Stage | "")}>
          <option value="">All stages</option>
          {STAGES.map((s) => (
            <option key={s} value={s}>
              {STAGE_LABEL[s]}
            </option>
          ))}
        </select>
        <select aria-label="Order" value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)}>
          {SORTS.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </select>
        <span className="muted push wide-only">
          {shown.length === apps.length ? "" : `${shown.length} of `}
          {apps.length} application{apps.length === 1 ? "" : "s"}
        </span>
      </div>
      {shown.length === 0 ? (
        <p className="muted">No applications match.</p>
      ) : (
        <table className="data-table stacks">
          <thead>
            <tr>
              <th scope="col">Job</th>
              <th scope="col">Stage</th>
              <th scope="col">Pay</th>
              <th scope="col">Next step</th>
              <th scope="col" aria-sort={sortKey === "next_due" ? "ascending" : undefined}>
                {sortKey === "next_due" ? "Due, soonest first" : "Due"}
              </th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>{active.map(row)}</tbody>
          {closed.length ? (
            <tbody>
              {needle || stage ? null : (
                <tr className="closed-row">
                  <td colSpan={6}>
                    <button type="button" className="fold-btn" aria-expanded={showClosed} onClick={() => setUnfolded((v) => !v)}>
                      {showClosed ? <ChevronDownIcon /> : <ChevronRightIcon />}
                      <span className="row-title">{closed.length} closed</span>
                      <span className="muted">{closedSummary(closed)}</span>
                    </button>
                  </td>
                </tr>
              )}
              {showClosed ? closed.map(row) : null}
            </tbody>
          ) : null}
        </table>
      )}
    </>
  );
}

const STAGE_TONE: Partial<Record<Stage, string>> = {
  interviewing: " badge-info",
  offer: " badge-ok",
  accepted: " badge-ok",
};

function ListRow({ app: a, onMove }: { app: ApplicationSummary; onMove: (stage: Stage) => void }) {
  const m = useTrackerMutations();
  const [deleting, setDeleting] = useState(false);
  const today = localToday();
  const closed = CLOSED_STAGES.includes(a.stage);
  const late = Boolean(a.next_due && a.next_due.due_on <= today);
  return (
    <>
      <tr className="app-row">
        <td>
          <Link to={`/tracker/applications/${a.id}`} className="row-title">
            {a.title}
          </Link>
          <div className="muted small">{a.company}</div>
        </td>
        <td>
          <span className={`badge${STAGE_TONE[a.stage] ?? ""}`}>{STAGE_LABEL[a.stage]}</span>
        </td>
        <td className="num">{formatPay(a)}</td>
        <td className="app-next">
          {a.next_due ? (
            <>
              {nextStep(a.next_due)}
              <span className={`phone-only${late ? " due" : ""}`}>, {dueInWords(a.next_due, today)}</span>
            </>
          ) : closed ? (
            ""
          ) : (
            <span className="muted">Nothing planned</span>
          )}
        </td>
        <td className={`wide-only${late ? " due" : ""}`}>
          {a.next_due ? formatDue(a.next_due, today) : ""}
        </td>
        <td className="cell-action">
          <Menu
            label={`Move stage, edit or delete ${a.title}`}
            items={[
              ...stageItems(a, onMove),
              { label: "Edit", to: `/tracker/applications/${a.id}?edit=1` },
              { label: "Delete", danger: true, onSelect: () => setDeleting(true) },
            ]}
          />
        </td>
      </tr>
      {deleting ? (
        <tr>
          <td colSpan={6}>
            {m.deleteApplication.error ? <Notice>{errorMessage(m.deleteApplication.error)}</Notice> : null}
            <ConfirmRow
              action="Delete application"
              busy={m.deleteApplication.isPending}
              onConfirm={() => m.deleteApplication.mutate(a.id)}
              onCancel={() => setDeleting(false)}
            >
              Delete {a.title} with its timeline, files, reminders and offer? Contacts are kept.
            </ConfirmRow>
          </td>
        </tr>
      ) : null}
    </>
  );
}
