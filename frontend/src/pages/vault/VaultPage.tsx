// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { PlusIcon } from "../../components/icons";
import { LoadError, StaleNotice } from "../../components/Load";
import { Menu } from "../../components/Menu";
import { AddButton, PageHead, SectionMenu } from "../../components/PageHead";
import { Button, FullPageLoader, SlideDrawer } from "../../components/ui";
import {
  childrenOf,
  KIND_LABEL,
  sectionOf,
  useEntries,
  useSummary,
  useVaultMutations,
  type Entry,
  type Kind,
  type VaultSummary,
} from "../../lib/vault";
import { DraftQuestion, EntryBlock, EntryForm, FactLine, SkillChip } from "./entries";
import { ImportReview, ImportsSection } from "./imports";
import { ProfileTab } from "./ProfileTab";
import { StoriesSection } from "./StoriesTab";

interface FactSection {
  slug: string;
  label: string;
  kind: Kind;
  add: string;
  /** Kinds that can sit under an item here. The first is the usual one. */
  lines: Kind[];
  /** Help shown when adding one. */
  hint: string;
}

const FACTS: FactSection[] = [
  {
    slug: "experience",
    label: "Experience",
    kind: "role",
    add: "Add a role",
    lines: ["achievement", "responsibility"],
    hint: "Use the official title and dates from your offer letter or HR records.",
  },
  {
    slug: "projects",
    label: "Projects",
    kind: "project",
    add: "Add a project",
    lines: ["achievement"],
    hint: "Work or personal projects you can talk about in detail.",
  },
  {
    slug: "skills",
    label: "Skills",
    kind: "skill",
    add: "Add a skill",
    lines: [],
    hint: "Only add what you'd be comfortable being asked about.",
  },
  {
    slug: "certifications",
    label: "Certifications",
    kind: "certification",
    add: "Add a certification",
    lines: [],
    hint: "Mark certifications you're still working toward as in progress.",
  },
  {
    slug: "education",
    label: "Education",
    kind: "education",
    add: "Add education",
    lines: ["achievement"],
    hint: "Degrees, diplomas, and formal programs.",
  },
  {
    slug: "links",
    label: "Links",
    kind: "link",
    add: "Add a link",
    lines: [],
    hint: "Portfolio, LinkedIn, GitHub, or a personal site.",
  },
];

const INDEX = [
  { slug: "profile", label: "Profile" },
  ...FACTS.map(({ slug, label }) => ({ slug, label })),
  { slug: "stories", label: "Stories" },
];
const SLUGS = [...INDEX.map((s) => s.slug), "imports"];
const ALL_KINDS = Object.keys(KIND_LABEL) as Kind[];

/** "19 verified facts. 1 draft needs your check before it can be used." */
export function vaultSentence(summary: VaultSummary | undefined): string {
  if (!summary) return "Your career facts in one place.";
  const verified = Object.values(summary.kinds).reduce((n, k) => n + k.verified, 0);
  const drafts = summary.needs_review;
  const facts = `${verified} verified fact${verified === 1 ? "" : "s"}.`;
  if (!drafts) return `${facts} Only verified facts are used in resumes, letters and scores.`;
  return drafts === 1
    ? `${facts} 1 draft needs your check before it can be used.`
    : `${facts} ${drafts} drafts need your check before they can be used.`;
}

/** Skills by level, best first, then the ones without a level. */
export function skillsByLevel(skills: Entry[]): [string, Entry[]][] {
  const levels: [string, string][] = [
    ["expert", "Expert"],
    ["proficient", "Proficient"],
    ["familiar", "Familiar"],
    ["", "No level"],
  ];
  return levels
    .map(([level, label]): [string, Entry[]] => [
      label,
      skills.filter((s) => ((s.data.level as string | null | undefined) ?? "") === level),
    ])
    .filter(([, list]) => list.length > 0);
}

export function VaultPage() {
  const { tab, importId } = useParams();
  if (!tab || !SLUGS.includes(tab)) return <Navigate to="/vault/experience" replace />;
  if (tab === "imports" && importId) return <ImportReview key={importId} id={importId} />;
  return <Vault tab={tab} />;
}

/** What the open form adds: a new fact of a kind, maybe under another one. */
interface Adding {
  kind: Kind;
  choices?: Kind[];
  parentId?: string;
  title: string;
  hint?: string;
}

function Vault({ tab }: { tab: string }) {
  const summary = useSummary();
  const entries = useEntries();
  const m = useVaultMutations();
  const navigate = useNavigate();
  const { key } = useLocation();
  const [params, setParams] = useSearchParams();
  const [opened, setOpened] = useState<Adding | "story" | null>(null);
  const [draftsOnly, setDraftsOnly] = useState(false);
  const ready = entries.data !== undefined;
  const onFacts = tab !== "profile" && tab !== "imports";
  const current = useShownSection(tab, key, ready && onFacts);

  // Links such as "Add a role to your vault" open the form through the address.
  const linked = params.has("add") ? (FACTS.find((s) => s.slug === tab) ?? (tab === "stories" ? "story" : null)) : null;
  const adding: Adding | "story" | null =
    opened ?? (linked && linked !== "story" ? { kind: linked.kind, title: linked.add, hint: linked.hint } : linked);

  function close() {
    setOpened(null);
    if (params.has("add")) setParams({}, { replace: true });
  }

  const kinds = summary.data?.kinds;
  const count = (slug: string) =>
    slug === "stories" ? summary.data?.stories.total : kinds?.[FACTS.find((s) => s.slug === slug)?.kind ?? "link"]?.total;
  const addFact = () =>
    setOpened({
      kind: entries.data?.some((e) => e.kind === "role") ? "achievement" : "role",
      choices: ALL_KINDS,
      title: "Add a fact",
      hint: "One fact at a time, in your own words.",
    });
  const isEmpty = entries.data?.length === 0 && summary.data?.stories.total === 0;

  return (
    <div className="page">
      <div className="tabbed">
        <PageHead
          inBar
          title="Career Vault"
          sub={vaultSentence(summary.data)}
          actions={
            <>
              <Link className="btn btn-secondary wide-only" to="/vault/imports">
                Import a resume
              </Link>
              <div className="wide-only">
                <AddButton label="Add a fact" onClick={addFact} />
              </div>
              <div className="phone-only">
                <Menu
                  label="Add to your vault"
                  className="btn btn-primary add-btn"
                  items={[
                    { label: "Add a fact", onSelect: addFact },
                    { label: "Add a story", onSelect: () => setOpened("story") },
                    { label: "Import a resume", to: "/vault/imports" },
                  ]}
                >
                  <PlusIcon />
                  Add
                </Menu>
              </div>
            </>
          }
        />
        <SectionMenu
          label="Vault sections"
          value={`/vault/${current}`}
          tabs={[
            ...INDEX.map((s) => ({
              to: `/vault/${s.slug}`,
              label: s.label,
              count: s.slug === "profile" ? undefined : count(s.slug),
            })),
            { to: "/vault/imports", label: "Import a resume" },
          ]}
        />
      </div>

      <div className="vault">
        <nav className="idx vault-idx" aria-label="Vault sections">
          {INDEX.map((s) => (
            <Link key={s.slug} to={`/vault/${s.slug}`} aria-current={current === s.slug ? "true" : undefined}>
              {s.label}
              {s.slug !== "profile" && count(s.slug) ? <span className="num">{count(s.slug)}</span> : null}
            </Link>
          ))}
        </nav>

        <div className="vault-main">
          {entries.isError && !entries.data ? <LoadError error={entries.error} onRetry={entries.refetch} /> : null}
          <StaleNotice query={[entries, summary]} />
          {tab === "imports" ? (
            <VaultSection slug="imports" title="Import a resume">
              <ImportsSection />
            </VaultSection>
          ) : entries.isPending ? (
            <FullPageLoader />
          ) : !entries.data ? null : tab === "profile" ? (
            <>
              <FirstDraft entries={entries.data} />
              <VaultSection slug="profile" title="Profile">
                <p className="muted">
                  This goes at the top of every resume and cover letter. Contact details are encrypted.
                </p>
                <ProfileTab />
              </VaultSection>
            </>
          ) : (
            <>
              {isEmpty ? (
                <section className="next vault-start">
                  <h2>Start your vault</h2>
                  <p>Bring in a resume you already have, or add your facts one at a time.</p>
                  <div className="row">
                    <Link className="btn btn-primary" to="/vault/imports">
                      Import a resume
                    </Link>
                  </div>
                </section>
              ) : null}
              {draftsOnly ? (
                <div className="row vault-filter" role="status">
                  <span className="grow">Showing only what still needs your check.</span>
                  <Button variant="ghost" size="sm" onClick={() => setDraftsOnly(false)}>
                    Show everything
                  </Button>
                </div>
              ) : null}
              {FACTS.map((s) => (
                <Facts
                  key={s.slug}
                  section={s}
                  entries={entries.data}
                  draftsOnly={draftsOnly}
                  onDraftsOnly={() => setDraftsOnly(true)}
                  onAdd={setOpened}
                />
              ))}
              <VaultSection
                slug="stories"
                title="Interview stories"
                add={{ label: "Add a story", onClick: () => setOpened("story") }}
              >
                <StoriesSection
                  adding={adding === "story"}
                  onAdding={(open) => (open ? setOpened("story") : close())}
                />
              </VaultSection>
            </>
          )}
        </div>
      </div>

      <SlideDrawer
        open={adding !== null && adding !== "story"}
        title={adding && adding !== "story" ? adding.title : ""}
        subtitle={adding && adding !== "story" ? adding.hint : undefined}
        onClose={close}
      >
        {adding && adding !== "story" ? (
          <EntryForm
            kind={adding.kind}
            kindChoices={adding.choices}
            parentId={adding.parentId}
            entries={entries.data ?? []}
            submitLabel="Add to vault"
            onCancel={close}
            onSubmit={(input) => m.create.mutateAsync(input)}
            onSaved={(saved) => {
              close();
              if (!onFacts) navigate(`/vault/${sectionOf(saved, [...(entries.data ?? []), saved])}`);
            }}
          />
        ) : null}
      </SlideDrawer>
    </div>
  );
}

/** Scrolls to the section in the address, and follows along while you scroll by hand. */
function useShownSection(tab: string, key: string, ready: boolean): string {
  const [seen, setSeen] = useState<{ key: string; slug: string } | null>(null);
  const byHand = useRef(false);

  useEffect(() => {
    byHand.current = false;
    if (!ready) return;
    const el = tab === FACTS[0]!.slug ? document.getElementById("main") : document.getElementById(`vault-${tab}`);
    if (tab === FACTS[0]!.slug) el?.scrollTo?.({ top: 0 });
    else el?.scrollIntoView?.({ block: "start" });
  }, [tab, key, ready]);

  useEffect(() => {
    if (!ready) return;
    const started = () => {
      byHand.current = true;
    };
    const scrolled = () => {
      if (!byHand.current) return;
      const above = INDEX.filter((s) => {
        const box = document.getElementById(`vault-${s.slug}`)?.getBoundingClientRect();
        return box && box.top < window.innerHeight * 0.35;
      });
      setSeen({ key, slug: above.at(-1)?.slug ?? FACTS[0]!.slug });
    };
    const starts = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
    starts.forEach((name) => window.addEventListener(name, started, { passive: true }));
    // Scroll events don't bubble, so listen on the way down.
    window.addEventListener("scroll", scrolled, { capture: true, passive: true });
    return () => {
      starts.forEach((name) => window.removeEventListener(name, started));
      window.removeEventListener("scroll", scrolled, { capture: true });
    };
  }, [key, ready]);

  return ready && seen?.key === key ? seen.slug : tab;
}

function VaultSection({
  slug,
  title,
  add,
  children,
}: {
  slug: string;
  title: string;
  add?: { label: string; onClick: () => void };
  children: ReactNode;
}) {
  return (
    <section id={`vault-${slug}`} className="vault-section" aria-label={title}>
      <header className="vault-section-head">
        <h2>{title}</h2>
        {add ? (
          <Button variant="ghost" size="sm" onClick={add.onClick}>
            <PlusIcon />
            {add.label}
          </Button>
        ) : null}
      </header>
      {children}
    </section>
  );
}

/** The first draft worth asking about. One under another draft waits for it. */
function nextDraft(drafts: Entry[]): Entry | undefined {
  const waiting = new Set(drafts.map((d) => d.id));
  return drafts.find((d) => !d.parent_id || !waiting.has(d.parent_id));
}

function FirstDraft({ entries }: { entries: Entry[] }) {
  const draft = nextDraft(entries.filter((e) => !e.verified));
  return draft ? <DraftQuestion key={draft.id} draft={draft} entries={entries} /> : null;
}

function Facts({
  section,
  entries,
  draftsOnly,
  onDraftsOnly,
  onAdd,
}: {
  section: FactSection;
  entries: Entry[];
  draftsOnly: boolean;
  onDraftsOnly: () => void;
  onAdd: (what: Adding) => void;
}) {
  const kids = childrenOf(entries);
  const linesOf = (e: Entry) => (kids.get(e.id) ?? []).filter((c) => section.lines.includes(c.kind));
  const drafts = entries.filter((e) => !e.verified && sectionOf(e, entries) === section.slug);
  const ask = nextDraft(drafts);
  let items = entries.filter((e) => e.kind === section.kind);
  let loose =
    section.slug === "experience" ? entries.filter((e) => e.kind === "achievement" && !e.parent_id) : [];
  if (draftsOnly) {
    items = items.filter((e) => !e.verified || linesOf(e).some((c) => !c.verified));
    loose = loose.filter((e) => !e.verified);
  }

  return (
    <VaultSection
      slug={section.slug}
      title={section.label}
      add={{
        label: section.add,
        onClick: () => onAdd({ kind: section.kind, title: section.add, hint: section.hint }),
      }}
    >
      {ask ? (
        <DraftQuestion
          key={ask.id}
          draft={ask}
          entries={entries}
          more={
            drafts.length > 1 && !draftsOnly ? (
              <button type="button" className="link-btn" onClick={onDraftsOnly}>
                See all {drafts.length} drafts here
              </button>
            ) : null
          }
        />
      ) : null}
      {items.length || loose.length ? null : (
        <p className="muted vault-none">
          {draftsOnly ? "Nothing here needs a check." : `No ${section.label.toLowerCase()} yet.`}
        </p>
      )}
      {section.kind === "skill" ? (
        <div className="stack">
          {skillsByLevel(items).map(([level, skills]) => (
            <div key={level} className="skill-level">
              <h3 className="muted">{level}</h3>
              <ul className="chips">
                {skills.map((s) => (
                  <SkillChip key={s.id} entry={s} entries={entries} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        items.map((e) => (
          <EntryBlock
            key={e.id}
            entry={e}
            entries={entries}
            lines={linesOf(e).filter((c) => !draftsOnly || !c.verified || !e.verified)}
            onAddLine={
              section.lines.length ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    onAdd({
                      kind: section.lines[0]!,
                      choices: section.lines.length > 1 ? section.lines : undefined,
                      parentId: e.id,
                      title: "Add a line",
                      hint: "Something you did, and the number that shows it if you have one.",
                    })
                  }
                >
                  <PlusIcon />
                  Add a line
                </Button>
              ) : null
            }
          />
        ))
      )}
      {loose.length ? (
        <div className="entry">
          <h3>Not tied to a role</h3>
          <ul>
            {loose.map((e) => (
              <FactLine key={e.id} entry={e} entries={entries} />
            ))}
          </ul>
        </div>
      ) : null}
    </VaultSection>
  );
}
