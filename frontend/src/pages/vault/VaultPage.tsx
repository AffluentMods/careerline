// SPDX-License-Identifier: Apache-2.0
import { useState } from "react";
import { Link, NavLink, Navigate, useParams, useSearchParams } from "react-router-dom";
import { PlusIcon } from "../../components/icons";
import { Button, Checkbox, FullPageLoader, Notice } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import {
  childrenOf,
  entryTitle,
  KIND_LABEL,
  useEntries,
  useSummary,
  useVaultMutations,
  type Entry,
  type Kind,
} from "../../lib/vault";
import { EntryForm, EntryItem } from "./entries";
import { ImportReview, ImportsTab } from "./imports";
import { ProfileTab } from "./ProfileTab";
import { StoriesTab } from "./StoriesTab";

interface EntryTab {
  slug: string;
  label: string;
  kind: Kind;
  childKinds?: Kind[];
  intro: string;
}

const ENTRY_TABS: EntryTab[] = [
  {
    slug: "experience",
    label: "Experience",
    kind: "role",
    childKinds: ["responsibility", "achievement"],
    intro: "Use the official title and dates from your offer letter or HR records.",
  },
  {
    slug: "projects",
    label: "Projects",
    kind: "project",
    childKinds: ["achievement"],
    intro: "Work or personal projects you can talk about in detail.",
  },
  { slug: "skills", label: "Skills", kind: "skill", intro: "Group skills by category to keep them easy to scan." },
  {
    slug: "certifications",
    label: "Certifications",
    kind: "certification",
    intro: "Mark certifications you're still working toward as in progress.",
  },
  {
    slug: "education",
    label: "Education",
    kind: "education",
    childKinds: ["achievement"],
    intro: "Degrees, diplomas, and formal programs.",
  },
  { slug: "links", label: "Links", kind: "link", intro: "Portfolio, LinkedIn, GitHub, or a personal site." },
];

const NAV_ITEMS = [
  { slug: "profile", label: "Profile" },
  ...ENTRY_TABS.map(({ slug, label }) => ({ slug, label })),
  { slug: "stories", label: "Stories" },
  { slug: "imports", label: "Imports" },
];

function DraftBanner({ draft }: { draft: Entry }) {
  const m = useVaultMutations();
  return (
    <div className="ask-box row-between" style={{ gap: 16, marginBottom: 22 }} role="region" aria-label="Draft to check">
      <div>
        <strong>Is this true?</strong> {entryTitle(draft)}
      </div>
      <div className="row" style={{ flexWrap: "nowrap" }}>
        <Button
          variant="primary"
          size="sm"
          busy={m.verify.isPending}
          onClick={() => m.verify.mutate({ ids: [draft.id], verified: true })}
        >
          Yes, verify
        </Button>
        <Button
          variant="ghost"
          size="sm"
          busy={m.remove.isPending}
          onClick={() => m.remove.mutate(draft.id)}
        >
          Delete
        </Button>
      </div>
    </div>
  );
}

export function VaultPage() {
  const { tab, importId } = useParams();
  const summary = useSummary();
  const entries = useEntries();
  if (!tab) return <Navigate to="/vault/experience" replace />;

  const kinds = summary.data?.kinds;
  const countFor = (slug: string): number | undefined => {
    if (!kinds) return undefined;
    if (slug === "stories") return summary.data?.stories.total;
    const t = ENTRY_TABS.find((x) => x.slug === slug);
    if (!t) return undefined;
    return kinds[t.kind]?.total;
  };

  const verifiedTotal = kinds
    ? Object.values(kinds).reduce((n, k) => n + k.verified, 0) + (summary.data?.stories.verified ?? 0)
    : null;
  const draftsTotal = summary.data?.needs_review ?? 0;
  const total = kinds
    ? Object.values(kinds).reduce((n, k) => n + k.total, 0) + (summary.data?.stories.total ?? 0)
    : null;

  const firstDraft = (entries.data ?? []).find((e) => !e.verified) ?? null;

  const subtitle =
    verifiedTotal !== null
      ? draftsTotal > 0
        ? `${verifiedTotal} verified fact${verifiedTotal === 1 ? "" : "s"}. ${draftsTotal} draft${draftsTotal === 1 ? "" : "s"} need${draftsTotal === 1 ? "s" : ""} your check before ${draftsTotal === 1 ? "it" : "they"} can be used.`
        : `${verifiedTotal} verified fact${verifiedTotal === 1 ? "" : "s"}. Only verified items are ever used by the AI to write or score anything.`
      : "Your career facts in one place. Only verified items are ever used by the AI to write or score anything.";

  return (
    <div className="page page-wide">
      <header className="page-head-row" style={{ marginBottom: 22 }}>
        <div>
          <h1>Career Vault</h1>
          <p className="muted">{subtitle}</p>
        </div>
        <div className="row">
          <Link className="btn btn-secondary" to="/vault/imports">
            Import a resume
          </Link>
          <Link className="btn btn-primary" to="/vault/experience?add=1">
            <PlusIcon />
            Add a fact
          </Link>
        </div>
      </header>

      {total === 0 && tab !== "imports" ? (
        <section className="empty empty-start" style={{ marginBottom: 22 }}>
          <h2>Start your vault</h2>
          <p>Bring in what you already have, or add facts one at a time.</p>
          <div className="row">
            <Link className="btn btn-primary" to="/vault/imports">
              Import a resume
            </Link>
            <Link className="btn btn-secondary" to="/vault/experience?add=1">
              Add your first role
            </Link>
          </div>
        </section>
      ) : null}

      <div className="vault-shell">
        <nav className="vault-idx" aria-label="Vault sections">
          {NAV_ITEMS.map((t) => {
            const n = countFor(t.slug);
            return (
              <NavLink key={t.slug} to={`/vault/${t.slug}`} className="vault-idx-link">
                <span>{t.label}</span>
                {n ? <span className="num muted small">{n}</span> : null}
              </NavLink>
            );
          })}
        </nav>

        <div className="vault-main">
          {firstDraft && tab !== "imports" ? <DraftBanner draft={firstDraft} /> : null}
          <VaultTab tab={tab} importId={importId} />
        </div>
      </div>
    </div>
  );
}

function VaultTab({ tab, importId }: { tab: string; importId?: string }) {
  const [params] = useSearchParams();
  if (tab === "profile") return <ProfileTab />;
  if (tab === "stories") return <StoriesTab />;
  if (tab === "imports") return importId ? <ImportReview id={importId} /> : <ImportsTab />;
  const def = ENTRY_TABS.find((t) => t.slug === tab);
  if (!def) return <Navigate to="/vault/experience" replace />;
  const add = params.has("add");
  return <EntryListTab key={`${def.slug}${add ? "-add" : ""}`} def={def} startAdding={add} />;
}

function EntryListTab({ def, startAdding }: { def: EntryTab; startAdding: boolean }) {
  const entries = useEntries();
  const m = useVaultMutations();
  const [adding, setAdding] = useState(startAdding);
  const [draftsOnly, setDraftsOnly] = useState(false);

  if (entries.isPending) return <FullPageLoader />;
  if (entries.isError) return <Notice>{errorMessage(entries.error)}</Notice>;

  const all = entries.data;
  const kids = childrenOf(all);
  const childKinds = def.childKinds ?? [];
  const hasDraft = (e: Entry) => !e.verified || (kids.get(e.id) ?? []).some((c) => !c.verified);
  let top = all.filter((e) => e.kind === def.kind);
  if (draftsOnly) top = top.filter(hasDraft);
  const loose =
    def.slug === "experience"
      ? all.filter((e) => e.kind === "achievement" && !e.parent_id && (!draftsOnly || !e.verified))
      : [];

  const groups =
    def.kind === "skill"
      ? Array.from(
          top.reduce((map, e) => {
            const cat = (e.data.category as string) || "Other";
            map.set(cat, [...(map.get(cat) ?? []), e]);
            return map;
          }, new Map<string, Entry[]>()),
        ).sort(([a], [b]) => (a === "Other" ? 1 : b === "Other" ? -1 : a.localeCompare(b)))
      : [["", top] as [string, Entry[]]];

  const label = KIND_LABEL[def.kind].toLowerCase();

  return (
    <section className="stack" aria-label={def.label}>
      <div className="row-between">
        <div>
          <h2>{def.label}</h2>
          <p className="muted small">{def.intro}</p>
        </div>
        <div className="row">
          <Checkbox label="Drafts only" checked={draftsOnly} onChange={(e) => setDraftsOnly(e.target.checked)} />
          {!adding ? (
            <Button variant="ghost" size="sm" onClick={() => setAdding(true)}>
              <PlusIcon />
              Add {label}
            </Button>
          ) : null}
        </div>
      </div>

      {adding ? (
        <div className="card">
          <h3>New {label}</h3>
          <EntryForm
            kind={def.kind}
            entries={all}
            submitLabel={`Add ${label}`}
            onCancel={() => setAdding(false)}
            onSubmit={async (input) => {
              await m.create.mutateAsync(input);
              setAdding(false);
            }}
          />
        </div>
      ) : null}

      {top.length === 0 && loose.length === 0 && !adding ? (
        <div className="empty">
          <p>{draftsOnly ? "No drafts here. Everything is verified." : `No ${def.label.toLowerCase()} yet.`}</p>
        </div>
      ) : null}

      {groups.map(([group, list]) =>
        list.length ? (
          <div key={group || "all"} className="stack-sm">
            {group ? <h3 className="section-title">{group}</h3> : null}
            <ul className={`entry-list${def.kind === "skill" ? " entry-list-compact" : ""}`}>
              {list.map((e) => (
                <EntryItem
                  key={e.id}
                  entry={e}
                  entries={all}
                  childEntries={(kids.get(e.id) ?? []).filter(
                    (c) => childKinds.includes(c.kind) && (!draftsOnly || !c.verified || !e.verified),
                  )}
                  childKinds={childKinds}
                />
              ))}
            </ul>
          </div>
        ) : null,
      )}

      {loose.length ? (
        <div className="stack-sm">
          <h3 className="section-title">Achievements not tied to a role</h3>
          <ul className="entry-list">
            {loose.map((e) => (
              <EntryItem key={e.id} entry={e} entries={all} />
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
