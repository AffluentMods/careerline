// SPDX-License-Identifier: Apache-2.0
import { useState, type ChangeEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { LoadError, StaleNotice } from "../../components/Load";
import { PageHead } from "../../components/PageHead";
import { Button, Checkbox, FullPageLoader, Notice } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { formatDate, localDate } from "../../lib/tracker";
import { useUndo } from "../../lib/undo";
import {
  KIND_LABEL,
  useEntries,
  useImport,
  useImports,
  useProfile,
  useVaultMutations,
  vaultKeys,
  type Entry,
  type ImportDetail,
  type ImportSummary,
  type Kind,
  type Profile,
} from "../../lib/vault";
import { ReviewLine } from "./entries";

const ALL_KINDS = Object.keys(KIND_LABEL) as Kind[];

const SUGGESTION_LABELS: Partial<Record<keyof Profile, string>> = {
  full_name: "Full name",
  headline: "Headline",
  location_text: "Location",
  email: "Email",
  phone: "Phone",
  summary: "Summary",
};

// --- pure helpers (unit tested) ----------------------------------------------------------

/** Order import entries parent-first and give each a nesting depth within the import. */
export function reviewOrder(entries: Entry[]): { entry: Entry; depth: number }[] {
  const ids = new Set(entries.map((e) => e.id));
  const kids = new Map<string, Entry[]>();
  const roots: Entry[] = [];
  for (const e of entries) {
    if (e.parent_id && ids.has(e.parent_id)) kids.set(e.parent_id, [...(kids.get(e.parent_id) ?? []), e]);
    else roots.push(e);
  }
  const out: { entry: Entry; depth: number }[] = [];
  const walk = (e: Entry, depth: number) => {
    out.push({ entry: e, depth });
    for (const c of kids.get(e.id) ?? []) walk(c, depth + 1);
  };
  roots.forEach((r) => walk(r, 0));
  return out;
}

/** Keep only selections that are still drafts in this import. */
export function liveSelection(selected: Set<string>, entries: Entry[]): string[] {
  const drafts = new Set(entries.filter((e) => !e.verified).map((e) => e.id));
  return [...selected].filter((id) => drafts.has(id));
}

/** The picked entries plus everything under them, because deleting one takes its lines along. */
export function withLinesUnder(ids: string[], entries: Entry[]): string[] {
  const out = new Set(ids);
  for (const { entry } of reviewOrder(entries)) if (entry.parent_id && out.has(entry.parent_id)) out.add(entry.id);
  return [...out];
}

/** Suggestions worth offering: non-empty and different from the current profile. */
export function usefulSuggestions(
  suggestions: Partial<Profile>,
  profile: Profile,
): { key: keyof Profile; value: string; replaces: string }[] {
  return (Object.keys(SUGGESTION_LABELS) as (keyof Profile)[])
    .map((key) => ({ key, value: (suggestions[key] ?? "").trim(), replaces: profile[key] }))
    .filter((s) => s.value && s.value !== s.replaces);
}

function formatSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
}

// --- list + upload --------------------------------------------------------------------------

const STEPS = [
  ["We read the text.", "The file itself isn't kept. The text is encrypted until you delete the import."],
  ["You check each line.", "Keep it, fix it, or delete it."],
  ["Verified lines join your vault.", "They count toward fit scores and new resumes."],
] as const;

export function ImportsSection() {
  const imports = useImports();
  const m = useVaultMutations();
  const navigate = useNavigate();
  const [over, setOver] = useState(false);
  const reading = m.upload.isPending;

  async function read(file: File | undefined) {
    if (!file || reading) return;
    try {
      const result = await m.upload.mutateAsync(file);
      navigate(`/vault/imports/${result.id}`);
    } catch {
      // shown below
    }
  }

  function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    void read(file);
  }

  return (
    <>
      <p className="muted">Every line becomes a draft. Nothing is used until you say it's true.</p>
      <div
        className={`drop${over ? " is-over" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void read(e.dataTransfer.files[0]);
        }}
      >
        <h3>{reading ? "Reading your resume" : "Drop a PDF or Word file here"}</h3>
        <label className="btn btn-primary file-btn" aria-disabled={reading || undefined}>
          {reading ? <span className="spinner" aria-hidden="true" /> : null}
          {reading ? "Reading" : "Choose a file"}
          <input
            type="file"
            className="sr-only"
            accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            disabled={reading}
            onChange={onFile}
          />
        </label>
        <p className="muted small">Up to 5 MB</p>
      </div>
      {m.upload.error ? <Notice>{errorMessage(m.upload.error)}</Notice> : null}

      <ol className="rows vault-steps">
        {STEPS.map(([what, detail], i) => (
          <li key={what}>
            <span className="step-number num" aria-hidden="true">
              {i + 1}
            </span>
            <div>
              <div className="row-title">{what}</div>
              <div className="muted small">{detail}</div>
            </div>
          </li>
        ))}
      </ol>

      {imports.isPending ? <FullPageLoader /> : null}
      {imports.isError && !imports.data ? <LoadError error={imports.error} onRetry={imports.refetch} /> : null}
      <StaleNotice query={imports} />
      {imports.data?.length ? (
        <section className="sec">
          <h3>Past imports</h3>
          <ul className="rows">
            {imports.data.map((imp) => (
              <ImportRow key={imp.id} imp={imp} />
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

function ImportRow({ imp }: { imp: ImportSummary }) {
  const left = imp.drafts_remaining;
  return (
    <li>
      <div className="grow">
        <div className="row-title">{imp.filename}</div>
        <div className="muted small">
          {formatDate(localDate(imp.created_at))}, {formatSize(imp.size_bytes)}, {imp.stats.total ?? 0} drafts found
        </div>
      </div>
      <span className={left ? "due" : "muted"}>{left ? `${left} to check` : "All checked"}</span>
      <Link
        className="btn btn-secondary btn-sm"
        to={`/vault/imports/${imp.id}`}
        aria-label={`${left ? "Review" : "Open"} ${imp.filename}`}
      >
        {left ? "Review" : "Open"}
      </Link>
    </li>
  );
}

// --- review --------------------------------------------------------------------------------

export function ImportReview({ id }: { id: string }) {
  const detail = useImport(id);
  const entries = useEntries();
  const profile = useProfile();

  if (detail.isPending || entries.isPending || profile.isPending) return <FullPageLoader />;
  if (!detail.data) {
    return (
      <div className="page">
        <PageHead back={{ to: "/vault/imports", label: "All imports" }} title="Review import" />
        <LoadError error={detail.error} onRetry={detail.refetch} />
      </div>
    );
  }
  if (!entries.data) return <LoadError error={entries.error} onRetry={entries.refetch} />;
  if (!profile.data) return <LoadError error={profile.error} onRetry={profile.refetch} />;
  return <Review imp={detail.data} all={entries.data} profile={profile.data} />;
}

function Review({ imp, all, profile }: { imp: ImportDetail; all: Entry[]; profile: Profile }) {
  const m = useVaultMutations();
  const navigate = useNavigate();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [discard, setDiscard] = useState(true);

  const undo = useUndo();

  const lines = imp.entries.filter((e) => !undo.isGone(e.id));
  const ordered = reviewOrder(lines);
  const drafts = lines.filter((e) => !e.verified);
  const live = liveSelection(selected, lines);
  const allSelected = drafts.length > 0 && live.length === drafts.length;

  function toggle(entryId: string, on: boolean) {
    setSelected((cur) => {
      const next = new Set(cur);
      if (on) next.add(entryId);
      else next.delete(entryId);
      return next;
    });
  }

  async function approveSelected() {
    setError(null);
    setBulkBusy(true);
    try {
      await m.verify.mutateAsync({ ids: live, verified: true });
      setSelected(new Set());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBulkBusy(false);
    }
  }

  function discardSelected() {
    setError(null);
    const gone = withLinesUnder(live, lines);
    const under = gone.length - live.length;
    undo.remove({
      id: gone,
      text: `${live.length} draft${live.length === 1 ? "" : "s"} discarded${
        under ? `, with ${under} line${under === 1 ? "" : "s"} under ${live.length === 1 ? "it" : "them"}` : ""
      }.`,
      path: live.map((entryId) => `/vault/entries/${entryId}`),
      refresh: [vaultKeys.all],
    });
    setSelected(new Set());
  }

  async function finish() {
    setError(null);
    try {
      await m.removeImport.mutateAsync({ id: imp.id, discardDrafts: discard });
      navigate("/vault/experience");
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const sections = imp.stats.sections ?? [];
  const found = imp.stats.total ?? 0;

  return (
    <div className="page">
      <PageHead
        back={{ to: "/vault/imports", label: "All imports" }}
        title={`Review ${imp.filename}`}
        sub={
          <>
            {found} drafts found
            {sections.length ? ` in ${sections.join(", ")}` : ""}. {drafts.length} left to review.
          </>
        }
        actions={
          <Button variant="secondary" onClick={() => setFinishing(true)}>
            Delete import
          </Button>
        }
      />

      {finishing ? (
        <div className="panel stack-sm import-finish" role="group" aria-label="Delete import">
          <p className="strong">Delete this import? Lines you approved stay in your vault.</p>
          <Checkbox
            checked={discard}
            onChange={(e) => setDiscard(e.target.checked)}
            label={`Also discard the ${drafts.length} draft${drafts.length === 1 ? "" : "s"} I haven't approved`}
          />
          <div className="row">
            <Button variant="danger" busy={m.removeImport.isPending} onClick={() => void finish()}>
              Delete import
            </Button>
            <Button variant="ghost" onClick={() => setFinishing(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {error ? <Notice>{error}</Notice> : null}

      <div className="import-review">
        <aside aria-label="Text read from the file">
          <h2>What we read</h2>
          <pre tabIndex={0}>{imp.text || "(no text found)"}</pre>
        </aside>

        <div>
          <Suggestions suggestions={imp.suggestions} profile={profile} />

          <h2>{found ? "Check each line" : "No lines found"}</h2>
          <p className="muted">
            {found
              ? "These were guessed from the layout. Compare them with your records, fix what's off, then approve them."
              : "We couldn't find sections like Experience or Education in this file. You can still copy facts from the text into your vault by hand."}
          </p>

          {drafts.length ? (
            <div className="bulk" role="toolbar" aria-label="Bulk actions">
              <Checkbox
                label={allSelected ? "Clear selection" : `Select all ${drafts.length} drafts`}
                checked={allSelected}
                onChange={(e) => setSelected(e.target.checked ? new Set(drafts.map((d) => d.id)) : new Set())}
              />
              <div className="row push">
                <Button size="sm" disabled={!live.length} busy={bulkBusy} onClick={() => void approveSelected()}>
                  Approve selected ({live.length})
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!live.length || bulkBusy}
                  onClick={discardSelected}
                >
                  Discard selected
                </Button>
              </div>
            </div>
          ) : null}

          <ul>
            {ordered.map(({ entry, depth }) => (
              <ReviewLine
                key={entry.id}
                entry={entry}
                entries={all}
                depth={depth}
                kindChoices={ALL_KINDS}
                checked={selected.has(entry.id)}
                onCheck={(on) => toggle(entry.id, on)}
              />
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

function Suggestions({ suggestions, profile }: { suggestions: Partial<Profile>; profile: Profile }) {
  const m = useVaultMutations();
  const offers = usefulSuggestions(suggestions, profile);
  const [chosen, setChosen] = useState<Set<keyof Profile>>(
    () => new Set(offers.filter((o) => !o.replaces).map((o) => o.key)),
  );
  const [done, setDone] = useState(false);
  if (!offers.length) return done ? <Notice tone="success">Profile updated.</Notice> : null;

  async function apply() {
    const next: Profile = { ...profile };
    for (const o of offers) if (chosen.has(o.key)) next[o.key] = o.value;
    try {
      await m.saveProfile.mutateAsync(next);
      setDone(true);
    } catch {
      // Shown below.
    }
  }

  return (
    <section className="panel stack import-profile">
      <div>
        <h2>Profile details found</h2>
        <p className="muted">Pick the ones to copy into your profile.</p>
      </div>
      <ul className="stack-sm">
        {offers.map((o) => (
          <li key={o.key}>
            <Checkbox
              checked={chosen.has(o.key)}
              onChange={(e) =>
                setChosen((cur) => {
                  const next = new Set(cur);
                  if (e.target.checked) next.add(o.key);
                  else next.delete(o.key);
                  return next;
                })
              }
              label={
                <>
                  <strong>{SUGGESTION_LABELS[o.key]}:</strong> {o.value}
                </>
              }
              hint={o.replaces ? `Replaces "${o.replaces}"` : undefined}
            />
          </li>
        ))}
      </ul>
      {m.saveProfile.error ? <Notice>{errorMessage(m.saveProfile.error)}</Notice> : null}
      <div>
        <Button
          variant="secondary"
          size="sm"
          disabled={!chosen.size}
          busy={m.saveProfile.isPending}
          onClick={() => void apply()}
        >
          Apply to profile
        </Button>
      </div>
    </section>
  );
}
