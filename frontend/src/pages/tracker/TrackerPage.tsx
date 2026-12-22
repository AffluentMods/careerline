// SPDX-License-Identifier: Apache-2.0
import { useMemo, useState } from "react";
import { Link, NavLink, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { PlusIcon } from "../../components/icons";
import { Button, Field, FullPageLoader, Notice, SelectField, SlideDrawer } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { useFollowUps } from "../../lib/followups";
import {
  CLOSED_STAGES,
  formatDate,
  formatDue,
  formatPay,
  localToday,
  STAGE_LABEL,
  STAGES,
  useApplications,
  useContacts,
  useOffers,
  useTrackerMutations,
  useTrackerSummary,
  type ApplicationSummary,
  type Stage,
} from "../../lib/tracker";
import { AgendaTab } from "./AgendaTab";
import { ApplicationForm } from "./ApplicationForm";
import { Board, FollowUpOffer, MoveMenu, useStageMove } from "./Board";
import { ContactsTab } from "./ContactsTab";
import { OffersTab } from "./OffersTab";

const TABS = [
  { slug: "board", label: "Board" },
  { slug: "list", label: "List" },
  { slug: "agenda", label: "Agenda" },
  { slug: "contacts", label: "Contacts" },
  { slug: "offers", label: "Offers" },
];

export function TrackerPage() {
  const { tab } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const [addManual, setAddManual] = useState(false);
  const [showClosed, setShowClosed] = useState(false);

  const summary = useTrackerSummary(localToday());
  const apps = useApplications();
  const contacts = useContacts();
  const offers = useOffers();
  const followUps = useFollowUps();
  const m = useTrackerMutations();
  const navigate = useNavigate();

  if (!tab || !TABS.some((t) => t.slug === tab)) return <Navigate to="/tracker/board" replace />;

  const addOpen = addManual || searchParams.get("add") === "1";
  const closeAdd = () => {
    setAddManual(false);
    if (searchParams.has("add")) {
      const next = new URLSearchParams(searchParams);
      next.delete("add");
      setSearchParams(next, { replace: true });
    }
  };

  const due = (summary.data?.overdue ?? 0) + (summary.data?.due_today ?? 0);
  const openTotal = summary.data?.open_total ?? 0;
  const closedCount = (apps.data ?? []).filter((a) => CLOSED_STAGES.includes(a.stage)).length;
  const quietCount = followUps.data?.length ?? 0;

  let subtitle = "Every application from Saved to a decision, with what you sent and who you talked to.";
  if (tab === "board" || tab === "list") {
    const parts = [`${openTotal} active application${openTotal === 1 ? "" : "s"}`];
    if (due > 0) parts.push(`${due} item${due === 1 ? "" : "s"} due today`);
    subtitle = `${parts.join(". ")}.`;
  } else if (tab === "agenda") {
    const parts: string[] = [];
    if (due > 0) parts.push(`${due} due today`);
    if (quietCount > 0) parts.push(`${quietCount} application${quietCount === 1 ? " has" : "s have"} gone quiet`);
    if (parts.length) subtitle = `${parts.join(", and ")}.`;
  }

  const countFor = (slug: string): number | undefined => {
    if (slug === "agenda" && due) return due;
    if (slug === "contacts" && contacts.data?.length) return contacts.data.length;
    if (slug === "offers" && offers.data?.length) return offers.data.length;
    return undefined;
  };

  return (
    <div className="jobs-page-shell">
      <div className="jobs-page-top">
        <header className="page-head-row" style={{ marginBottom: 14 }}>
          <div>
            <h1>Tracker</h1>
            <p className="muted">{subtitle}</p>
          </div>
          <div className="row">
            {tab === "board" && closedCount > 0 ? (
              <Button variant="secondary" onClick={() => setShowClosed((v) => !v)}>
                {showClosed ? `Hide ${closedCount} closed` : `Show ${closedCount} closed`}
              </Button>
            ) : null}
            {tab === "board" || tab === "list" ? (
              <Button variant="primary" onClick={() => setAddManual(true)}>
                <PlusIcon />
                Add application
              </Button>
            ) : null}
          </div>
        </header>

        <nav className="tabs" aria-label="Tracker sections" style={{ borderBottom: "none" }}>
          {TABS.map((t) => {
            const n = countFor(t.slug);
            return (
              <NavLink key={t.slug} to={`/tracker/${t.slug}`} className="tab">
                {t.label}
                {n ? <span className="tab-count">{n}</span> : null}
              </NavLink>
            );
          })}
        </nav>
      </div>

      {tab === "board" ? (
        <Applications view="board" showClosed={showClosed} />
      ) : tab === "list" ? (
        <div className="page page-wide">
          <Applications view="list" showClosed={showClosed} />
        </div>
      ) : (
        <div className="page page-wide">
          {tab === "agenda" ? <AgendaTab /> : null}
          {tab === "contacts" ? <ContactsTab /> : null}
          {tab === "offers" ? <OffersTab /> : null}
        </div>
      )}

      <SlideDrawer
        open={addOpen}
        title="Add application"
        subtitle="Track a job you're considering or have already applied to."
        onClose={closeAdd}
      >
        <ApplicationForm
          withStage
          submitLabel="Add application"
          onCancel={closeAdd}
          onSubmit={async (body) => {
            const created = await m.createApplication.mutateAsync(body);
            closeAdd();
            navigate(`/tracker/applications/${created.id}`);
          }}
        />
      </SlideDrawer>
    </div>
  );
}

function Applications({ view, showClosed }: { view: "board" | "list"; showClosed: boolean }) {
  const apps = useApplications();

  if (apps.isPending) return <FullPageLoader />;
  if (apps.isError) return <div className="page"><Notice>{errorMessage(apps.error)}</Notice></div>;

  if (apps.data.length === 0) {
    return (
      <div className="page">
        <div className="empty">
          <p>Nothing tracked yet. Add the first job you&apos;re considering, even if you haven&apos;t applied.</p>
        </div>
      </div>
    );
  }

  return view === "board" ? <Board apps={apps.data} showClosed={showClosed} /> : <ListView apps={apps.data} />;
}

type SortKey = "company" | "title" | "stage" | "applied_on" | "last_activity_at" | "next_due";

export function sortApplications(apps: ApplicationSummary[], key: SortKey, asc: boolean): ApplicationSummary[] {
  const value = (a: ApplicationSummary): string => {
    switch (key) {
      case "stage":
        return String(STAGES.indexOf(a.stage)).padStart(2, "0");
      case "next_due":
        return a.next_due?.due_on ?? "9999-12-31";
      case "applied_on":
        return a.applied_on ?? "";
      default:
        return String(a[key] ?? "").toLowerCase();
    }
  };
  const sorted = [...apps].sort((a, b) => value(a).localeCompare(value(b)));
  return asc ? sorted : sorted.reverse();
}

function ListView({ apps }: { apps: ApplicationSummary[] }) {
  const [stage, setStage] = useState<Stage | "">("");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: "last_activity_at", asc: false });
  const { move, followUp, clearFollowUp, error } = useStageMove();
  const today = localToday();

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const filtered = apps.filter(
      (a) =>
        (!stage || a.stage === stage) &&
        (!needle || `${a.title} ${a.company} ${a.location}`.toLowerCase().includes(needle)),
    );
    return sortApplications(filtered, sort.key, sort.asc);
  }, [apps, stage, q, sort]);

  const header = (key: SortKey, label: string) => (
    <th aria-sort={sort.key === key ? (sort.asc ? "ascending" : "descending") : "none"}>
      <button
        className="link-btn sort-btn"
        onClick={() => setSort((cur) => ({ key, asc: cur.key === key ? !cur.asc : key !== "last_activity_at" }))}
      >
        {label}
        {sort.key === key ? (sort.asc ? " ↑" : " ↓") : ""}
      </button>
    </th>
  );

  return (
    <div className="stack">
      {followUp ? <FollowUpOffer app={followUp} onClose={clearFollowUp} /> : null}
      {error ? <Notice>{error}</Notice> : null}
      <div className="row-between tab-toolbar">
        <div className="filters">
          <Field label="Search" placeholder="Title, company, or location..." value={q} onChange={(e) => setQ(e.target.value)} />
          <SelectField
            label="Stage"
            value={stage}
            placeholder="All stages"
            options={STAGES.map((s) => ({ value: s, label: STAGE_LABEL[s] }))}
            onChange={(e) => setStage(e.target.value as Stage | "")}
          />
        </div>
        <p className="muted small num">
          {rows.length} of {apps.length}
        </p>
      </div>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              {header("title", "Job")}
              {header("company", "Company")}
              {header("stage", "Stage")}
              {header("applied_on", "Applied")}
              {header("next_due", "Next due")}
              {header("last_activity_at", "Last activity")}
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id}>
                <td data-label="Job">
                  <Link to={`/tracker/applications/${a.id}`} className="row-title">
                    {a.title}
                  </Link>
                  {formatPay(a) ? <span className="muted small"> · {formatPay(a)}</span> : null}
                </td>
                <td data-label="Company">{a.company}</td>
                <td data-label="Stage">
                  <MoveMenu app={a} onMove={(s) => void move(a, s)} />
                </td>
                <td data-label="Applied">{formatDate(a.applied_on)}</td>
                <td data-label="Next due">{a.next_due ? `${formatDue(a.next_due, today)}: ${a.next_due.title}` : ""}</td>
                <td data-label="Last activity">{new Date(a.last_activity_at).toLocaleDateString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 ? <p className="muted small table-empty">No applications match.</p> : null}
      </div>
    </div>
  );
}
