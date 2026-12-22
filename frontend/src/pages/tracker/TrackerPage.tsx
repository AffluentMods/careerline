// SPDX-License-Identifier: Apache-2.0
import { useState, type ReactNode } from "react";
import { Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { LoadError, StaleNotice } from "../../components/Load";
import { AddButton, PageHead, SectionTabs } from "../../components/PageHead";
import { Button, FullPageLoader, SlideDrawer } from "../../components/ui";
import { useQuiet } from "../../lib/followups";
import {
  CALENDAR_URL,
  CLOSED_STAGES,
  dueInWords,
  localToday,
  useAgenda,
  useApplications,
  useContacts,
  useOffers,
  useTrackerMutations,
  useTrackerSummary,
  type AgendaItem,
  type Offer,
} from "../../lib/tracker";
import { AgendaTab } from "./AgendaTab";
import { ApplicationForm } from "./ApplicationForm";
import { Board } from "./Board";
import { ContactForm, ContactsTab, EMPTY_CONTACT } from "./ContactsTab";
import { ListTab } from "./ListTab";
import { OffersTab } from "./OffersTab";
import { ReminderForm } from "./ReminderForm";

const TABS = ["board", "list", "agenda", "contacts", "offers"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = {
  board: "Board",
  list: "List",
  agenda: "Agenda",
  contacts: "Contacts",
  offers: "Offers",
};

/** "1 follow-up is due today", "3 things are due or overdue", or nothing. */
export function dueSentence(agenda: AgendaItem[], today: string): string {
  const now = agenda.filter((a) => a.due_on <= today);
  if (!now.length) return "";
  const what = now.every((a) => a.kind === "follow_up") ? "follow-up" : "thing";
  const when = now.some((a) => a.due_on < today) ? "due or overdue" : "due today";
  return `${now.length} ${what}${now.length === 1 ? " is" : "s are"} ${when}`;
}

export function offersSentence(offers: Offer[], today: string): string {
  if (!offers.length) return "Offers you add to an application show up here.";
  const next = offers
    .filter((o) => o.stage === "offer" && o.deadline && o.deadline >= today)
    .sort((a, b) => a.deadline!.localeCompare(b.deadline!))[0];
  const start = offers.length > 1 ? `${offers.length} offers to compare. ` : "";
  if (!next) return start.trim() || "1 offer.";
  const day = dueInWords({ due_on: next.deadline!, due_time: null }, today);
  return `${start}${next.company || next.application_title} needs an answer by ${day}.`;
}

export function TrackerPage() {
  const { tab } = useParams();
  if (!TABS.includes(tab as Tab)) return <Navigate to="/tracker/board" replace />;
  return <Tracker key={tab} tab={tab as Tab} />;
}

function Tracker({ tab }: { tab: Tab }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const [editOffer, setEditOffer] = useState<string | null>(null);
  const today = localToday();
  const apps = useApplications();
  const summary = useTrackerSummary(today);
  const agenda = useAgenda(today, 60);
  const contacts = useContacts();
  const offers = useOffers();
  const quiet = useQuiet().data?.length ?? 0;
  const m = useTrackerMutations();
  const navigate = useNavigate();

  const due = (summary.data?.overdue ?? 0) + (summary.data?.due_today ?? 0);
  const active = summary.data?.open_total ?? 0;
  const closed = (apps.data ?? []).filter((a) => CLOSED_STAGES.includes(a.stage)).length;
  const dueNow = dueSentence(agenda.data ?? [], today);
  const open = adding || searchParams.get("add") === "1";

  function closeAdd() {
    setAdding(false);
    if (searchParams.has("add")) {
      const next = new URLSearchParams(searchParams);
      next.delete("add");
      setSearchParams(next, { replace: true });
    }
  }

  const add = (label: string) => <AddButton label={label} onClick={() => setAdding(true)} />;
  const appSentence = active
    ? [`${active} active application${active === 1 ? "" : "s"}`, dueNow].filter(Boolean).join(". ") + "."
    : "Follow every application from Saved to a decision.";
  const quietText = quiet ? `${quiet} application${quiet === 1 ? " has" : "s have"} gone quiet` : "";
  const people = contacts.data?.length ?? 0;

  const head: Record<Tab, { sub: string; actions: ReactNode }> = {
    board: {
      sub: appSentence,
      actions: (
        <>
          {closed ? (
            <Button variant="secondary" className="wide-only" aria-pressed={showClosed} onClick={() => setShowClosed((v) => !v)}>
              {showClosed ? "Hide" : "Show"} {closed} closed
            </Button>
          ) : null}
          {add("Add application")}
        </>
      ),
    },
    list: { sub: appSentence, actions: add("Add application") },
    agenda: {
      sub: [dueNow, quietText].filter(Boolean).join(", and ").concat(dueNow || quietText ? "." : "") || "Nothing is due today.",
      actions: (
        <>
          {agenda.data?.length ? (
            <a
              className="btn btn-secondary"
              href={CALENDAR_URL}
              download
              title="A file with your interviews, reminders and deadlines, for your own calendar app"
            >
              Calendar file
            </a>
          ) : null}
          {add("Add reminder")}
        </>
      ),
    },
    contacts: {
      sub: people
        ? `${people} ${people === 1 ? "person is" : "people are"} helping with your search.`
        : "Recruiters, hiring managers, and the people who refer you.",
      actions: add("Add contact"),
    },
    offers: {
      sub: offersSentence(offers.data ?? [], today),
      actions:
        offers.data?.length === 1 ? (
          <Button variant="secondary" onClick={() => setEditOffer(offers.data![0]!.id)}>
            Edit offer
          </Button>
        ) : null,
    },
  };
  const count: Partial<Record<Tab, number>> = { agenda: due, contacts: people, offers: offers.data?.length };

  return (
    <div className="page">
      <div className="tabbed">
        <PageHead inBar title="Tracker" {...head[tab]} />
        <SectionTabs
          label="Tracker sections"
          tabs={TABS.map((t) => ({ to: `/tracker/${t}`, label: TAB_LABEL[t], count: count[t] }))}
        />
      </div>

      {tab === "board" || tab === "list" ? <StaleNotice query={apps} /> : null}
      {tab === "agenda" ? (
        <AgendaTab />
      ) : tab === "contacts" ? (
        <ContactsTab onAdd={() => setAdding(true)} />
      ) : tab === "offers" ? (
        <OffersTab editing={editOffer} onEdit={setEditOffer} />
      ) : apps.isPending ? (
        <FullPageLoader />
      ) : !apps.data ? (
        <LoadError error={apps.error} onRetry={apps.refetch} />
      ) : !apps.data.length ? (
        <div className="empty">
          <p>Nothing tracked yet. Add the first job you&apos;re considering, even if you haven&apos;t applied.</p>
          <Button variant="secondary" onClick={() => setAdding(true)}>
            Add your first application
          </Button>
        </div>
      ) : tab === "board" ? (
        <Board apps={apps.data} showClosed={showClosed} />
      ) : (
        <ListTab apps={apps.data} />
      )}

      <SlideDrawer
        open={open && (tab === "board" || tab === "list")}
        title="Add application"
        subtitle="A job you're considering, or one you've already applied to."
        onClose={closeAdd}
      >
        <ApplicationForm
          withStage
          submitLabel="Add application"
          onCancel={closeAdd}
          onSubmit={(body) => m.createApplication.mutateAsync(body)}
          onSaved={(created) => {
            closeAdd();
            navigate(`/tracker/applications/${created.id}`);
          }}
        />
      </SlideDrawer>
      <SlideDrawer open={open && tab === "agenda"} title="Add reminder" onClose={closeAdd}>
        <ReminderForm onDone={closeAdd} />
      </SlideDrawer>
      <SlideDrawer open={open && tab === "contacts"} title="Add contact" onClose={closeAdd}>
        <ContactForm
          draftKey="new"
          initial={EMPTY_CONTACT}
          submitLabel="Add contact"
          onCancel={closeAdd}
          onSubmit={(body) => m.createContact.mutateAsync(body)}
        />
      </SlideDrawer>
    </div>
  );
}
