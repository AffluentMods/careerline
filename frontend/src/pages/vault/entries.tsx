// SPDX-License-Identifier: Apache-2.0
/** The form for a vault fact, and the ways a fact is shown: a line, a block, a chip, and a draft to review. */
import { useState, type FormEvent, type ReactNode } from "react";
import { CheckIcon } from "../../components/icons";
import { Menu, type MenuItem } from "../../components/Menu";
import {
  Button,
  Checkbox,
  ConfirmRow,
  Field,
  Notice,
  SelectField,
  SlideDrawer,
  TextAreaField,
} from "../../components/ui";
import { errorMessage, fieldErrors } from "../../lib/api";
import { webHref } from "../../lib/links";
import {
  ALLOWED_PARENTS,
  FIELDS,
  KIND_LABEL,
  convertForm,
  draftClaim,
  entryDates,
  entryState,
  entrySubtitle,
  entryTitle,
  fromForm,
  metricText,
  parentOptions,
  toForm,
  useVaultMutations,
  type Entry,
  type EntryInput,
  type FormValues,
  type Kind,
} from "../../lib/vault";

const DATE_PATTERN = "(19|20)\\d{2}(-(0[1-9]|1[0-2]))?";

export interface EntryFormProps {
  kind: Kind;
  /** Kinds the user may switch to (import review). Omit to lock the kind. */
  kindChoices?: Kind[];
  initial?: Entry;
  parentId?: string | null;
  entries: Entry[];
  submitLabel: string;
  onSubmit: (input: EntryInput) => Promise<unknown>;
  onCancel: () => void;
}

export function EntryForm({
  kind: startKind,
  kindChoices,
  initial,
  parentId = null,
  entries,
  submitLabel,
  onSubmit,
  onCancel,
}: EntryFormProps) {
  const [kind, setKind] = useState<Kind>(startKind);
  const [values, setValues] = useState<FormValues>(() => toForm(startKind, initial?.data ?? {}));
  const [parent, setParent] = useState<string>(initial ? (initial.parent_id ?? "") : (parentId ?? ""));
  const [evidence, setEvidence] = useState(initial?.evidence_note ?? "");
  const [verified, setVerified] = useState(initial ? initial.verified : true);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const parentsAllowed = ALLOWED_PARENTS[kind];
  const canHaveParent = parentsAllowed.some((k) => k !== null);
  const needsParent = !parentsAllowed.includes(null);
  const parentChoices = parentOptions(entries, kind, initial?.id);
  const errs = fieldErrors(error);

  function changeKind(next: Kind) {
    setValues((v) => convertForm(kind, next, v));
    setKind(next);
    if (!ALLOWED_PARENTS[next].some((k) => k !== null)) setParent("");
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit({
        kind,
        parent_id: canHaveParent && parent ? parent : null,
        data: fromForm(kind, values),
        evidence_note: evidence.trim(),
        verified,
      });
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  const set = (name: string) => (v: string) => setValues((cur) => ({ ...cur, [name]: v }));

  return (
    <form className="stack" onSubmit={submit}>
      {kindChoices ? (
        <SelectField
          label="Kind"
          value={kind}
          onChange={(e) => changeKind(e.target.value as Kind)}
          options={kindChoices.map((k) => ({ value: k, label: KIND_LABEL[k] }))}
        />
      ) : null}
      <div className="form-grid">
        {FIELDS[kind].map((f) => {
          const common = {
            label: f.label + (f.required ? "" : " (optional)"),
            value: values[f.name] ?? "",
            required: f.required,
            maxLength: f.maxLength,
          };
          const hint = errs[f.name] ? <span className="field-error">{errs[f.name]}</span> : f.hint;
                    if (f.type === "textarea") {
            return (
              <div key={f.name} className="span-2">
                <TextAreaField {...common} hint={hint} onChange={(e) => set(f.name)(e.target.value)} />
              </div>
            );
          }
          if (f.type === "select") {
            return (
              <SelectField
                key={f.name}
                {...common}
                hint={hint}
                options={f.options ?? []}
                placeholder={f.required ? undefined : "Not set"}
                onChange={(e) => set(f.name)(e.target.value)}
              />
            );
          }
          return (
            <Field
              key={f.name}
              {...common}
              hint={hint}
              type={f.type === "url" ? "url" : "text"}
              inputMode={f.type === "date" ? "numeric" : undefined}
              pattern={f.type === "date" ? DATE_PATTERN : undefined}
              placeholder={f.type === "date" ? "2024-05" : undefined}
              onChange={(e) => set(f.name)(e.target.value)}
            />
          );
        })}
        {canHaveParent ? (
          <SelectField
            label={needsParent ? "Belongs to" : "Belongs to (optional)"}
            value={parent}
            required={needsParent}
            onChange={(e) => setParent(e.target.value)}
            placeholder={needsParent ? "Choose one" : "Nothing (stands alone)"}
            options={parentChoices.map((p) => ({
              value: p.id,
              label: `${KIND_LABEL[p.kind]}: ${entryTitle(p)}${entrySubtitle(p) ? `, ${entrySubtitle(p)}` : ""}`,
            }))}
            hint={errs.parent_id}
          />
        ) : null}
        <div className="span-2">
          <TextAreaField
            label="Evidence (optional)"
            rows={2}
            value={evidence}
            maxLength={2000}
            onChange={(e) => setEvidence(e.target.value)}
            hint="Where this can be checked, such as an offer letter, certificate ID, or review."
          />
        </div>
      </div>
      <Checkbox
        checked={verified}
        onChange={(e) => setVerified(e.target.checked)}
        label="I confirm this is accurate"
        hint="Unticked entries stay drafts. Drafts are never used by the AI."
      />
      {error ? <Notice>{errorMessage(error)}</Notice> : null}
      <div className="row drawer-foot">
        <Button type="submit" busy={busy}>
          {submitLabel}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function StateBadge({ entry }: { entry: Pick<Entry, "verified" | "usable"> }) {
  const state = entryState(entry);
  if (state === "verified") return <span className="badge badge-ok">Verified</span>;
  if (state === "blocked")
    return (
      <span className="badge badge-warn" title="Verify the item this belongs to before the AI can use it">
        Parent is a draft
      </span>
    );
  return (
    <span className="badge badge-warn" title="Drafts are never used by the AI">
      Draft
    </span>
  );
}

/** Only a line under a role can be a responsibility. */
function hasRole(entry: Entry, entries: Entry[]): boolean {
  return entries.find((e) => e.id === entry.parent_id)?.kind === "role";
}

/** Everything you can do to one saved fact. `panel` holds the forms and questions the menu opens. */
function useEntryActions(entry: Entry, entries: Entry[], kindChoices?: Kind[]) {
  const m = useVaultMutations();
  const [open, setOpen] = useState<"edit" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const kind = KIND_LABEL[entry.kind].toLowerCase();
  const under = entries.filter((e) => e.parent_id === entry.id).length;
  const canSwitch = !under && kindChoices?.includes(entry.kind) && (kindChoices.length > 2 || hasRole(entry, entries));

  async function setVerified(verified: boolean) {
    setError(null);
    try {
      await m.verify.mutateAsync({ ids: [entry.id], verified });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function remove() {
    setError(null);
    try {
      await m.remove.mutateAsync(entry.id);
    } catch (err) {
      setError(errorMessage(err));
      setOpen(null);
    }
  }

  const items: MenuItem[] = [
    { label: "Edit", onSelect: () => setOpen("edit") },
    entry.verified
      ? { label: "Mark as draft", onSelect: () => void setVerified(false) }
      : { label: "Verify", onSelect: () => void setVerified(true) },
    { label: "Delete", danger: true, onSelect: () => setOpen("delete") },
  ];

  const panel = (
    <>
      {open === "delete" ? (
        <ConfirmRow
          action="Delete"
          busy={m.remove.isPending}
          onConfirm={() => void remove()}
          onCancel={() => setOpen(null)}
        >
          Delete this {kind}
          {under ? ` and the ${under === 1 ? "line" : `${under} lines`} under it` : ""}?
        </ConfirmRow>
      ) : null}
      {error ? <Notice>{error}</Notice> : null}
      <SlideDrawer open={open === "edit"} title={`Edit ${kind}`} onClose={() => setOpen(null)}>
        <EntryForm
          kind={entry.kind}
          kindChoices={canSwitch ? kindChoices : undefined}
          initial={entry}
          entries={entries}
          submitLabel="Save"
          onCancel={() => setOpen(null)}
          onSubmit={async (input) => {
            const { kind: nextKind, ...body } = input;
            await m.update.mutateAsync({
              id: entry.id,
              body: nextKind === entry.kind ? body : { ...body, kind: nextKind },
            });
            setOpen(null);
          }}
        />
      </SlideDrawer>
    </>
  );

  return { items, panel, edit: () => setOpen("edit"), verify: () => setVerified(true), verifying: m.verify.isPending };
}

/** What a fact says: its text, and the number behind it in bold. */
function FactText({ entry }: { entry: Entry }) {
  const metric = metricText(entry);
  const title = entryTitle(entry);
  return (
    <>
      {metric && !/[.!?]$/.test(title) ? `${title}.` : title}
      {metric ? <strong className="teal"> {metric}</strong> : null}
    </>
  );
}

function Tags({ entry }: { entry: Entry }) {
  return (
    <>
      {!entry.usable ? <StateBadge entry={entry} /> : null}
      {entry.source === "api" ? (
        <span className="badge" title="Added by an AI agent with one of your API keys">
          From API
        </span>
      ) : null}
    </>
  );
}

function Evidence({ entry }: { entry: Entry }) {
  return entry.evidence_note ? <p className="muted small">Evidence: {entry.evidence_note}</p> : null;
}

/** One line under a role, project or school. */
export function FactLine({ entry, entries }: { entry: Entry; entries: Entry[] }) {
  const { items, panel } = useEntryActions(entry, entries, ["achievement", "responsibility"]);
  return (
    <li className="fact" data-kind={entry.kind}>
      <div className="fact-line">
        <span className={`fact-mark${entry.usable ? "" : " is-draft"}`}>{entry.usable ? <CheckIcon /> : null}</span>
        <div className="grow">
          <FactText entry={entry} />
          <Evidence entry={entry} />
        </div>
        <Tags entry={entry} />
        <Menu label={`Edit or delete: ${entryTitle(entry)}`} items={items} />
      </div>
      {panel}
    </li>
  );
}

/** A role, project, certification, school or link, with the lines under it. */
export function EntryBlock({
  entry,
  entries,
  lines = [],
  onAddLine,
}: {
  entry: Entry;
  entries: Entry[];
  lines?: Entry[];
  onAddLine?: ReactNode;
}) {
  const { items, panel } = useEntryActions(entry, entries);
  const url = typeof entry.data.url === "string" ? webHref(entry.data.url) : undefined;
  const about = entry.kind === "link" ? "" : [entrySubtitle(entry), entryDates(entry)].filter(Boolean).join(", ");
  const body = (entry.kind === "role" ? entry.data.summary : entry.kind === "project" ? entry.data.description : "") as
    | string
    | undefined;
  return (
    <article className="entry" data-kind={entry.kind}>
      <div className="row-between row-top">
        <div className="grow">
          <div className="row">
            <h3>{entryTitle(entry)}</h3>
            <Tags entry={entry} />
          </div>
          {about ? <p className="muted">{about}</p> : null}
          {body ? <p className="prose plain-text">{body}</p> : null}
          {url ? (
            <a href={url} target="_blank" rel="noopener noreferrer">
              {url.replace(/^https:\/\/(www\.)?/, "").replace(/\/$/, "")}
            </a>
          ) : null}
          <Evidence entry={entry} />
        </div>
        <div className="row nowrap">
          {onAddLine}
          <Menu label={`Edit or delete: ${entryTitle(entry)}`} items={items} />
        </div>
      </div>
      {panel}
      {lines.length ? (
        <ul>
          {lines.map((l) => (
            <FactLine key={l.id} entry={l} entries={entries} />
          ))}
        </ul>
      ) : null}
    </article>
  );
}

/** A skill. The chip itself opens what you can do with it. */
export function SkillChip({ entry, entries }: { entry: Entry; entries: Entry[] }) {
  const { items, panel } = useEntryActions(entry, entries);
  const name = entryTitle(entry);
  return (
    <li>
      <Menu label={`Edit or delete: ${name}`} className={`chip${entry.usable ? "" : " is-draft"}`} align="left" items={items}>
        {entry.usable ? name : `${name}, needs a check`}
      </Menu>
      {panel}
    </li>
  );
}

/** A draft read from a file, with a box to pick it for keeping or discarding. */
export function ReviewLine({
  entry,
  entries,
  depth,
  kindChoices,
  checked,
  onCheck,
}: {
  entry: Entry;
  entries: Entry[];
  depth: number;
  kindChoices: Kind[];
  checked: boolean;
  onCheck: (checked: boolean) => void;
}) {
  const { items, panel, edit } = useEntryActions(entry, entries, kindChoices);
  const title = entryTitle(entry);
  const about = [KIND_LABEL[entry.kind], entrySubtitle(entry), entryDates(entry)].filter(Boolean).join(", ");
  return (
    <li className={`fact${depth ? " is-under" : ""}`} data-kind={entry.kind}>
      <div className="fact-line">
        {entry.verified ? (
          <span className="fact-mark">
            <CheckIcon />
          </span>
        ) : (
          <input
            type="checkbox"
            aria-label={`Select ${title}`}
            checked={checked}
            onChange={(e) => onCheck(e.target.checked)}
          />
        )}
        <div className="grow">
          <FactText entry={entry} />
          <p className="muted small">{about}</p>
        </div>
        {entry.verified ? <Tags entry={entry} /> : null}
        <Button variant="ghost" size="sm" aria-label={`Edit ${title}`} onClick={edit}>
          Edit
        </Button>
        <Menu label={`More for ${title}`} items={items.slice(1)} />
      </div>
      {panel}
    </li>
  );
}

/** Asks about one draft in a plain sentence, so it can be answered on the spot. */
export function DraftQuestion({
  draft,
  entries,
  more,
}: {
  draft: Entry;
  entries: Entry[];
  /** Shown after the question when more drafts wait. */
  more?: ReactNode;
}) {
  const { items, panel, edit, verify, verifying } = useEntryActions(draft, entries, ["achievement", "responsibility"]);
  return (
    <div className="draft-question" role="region" aria-label="Draft to check">
      <div className="ask row-between">
        <div className="grow">
          <strong>Is this true?</strong> {draftClaim(draft, entries.find((e) => e.id === draft.parent_id))} {more}
        </div>
        <div className="row">
          <Button size="sm" busy={verifying} onClick={() => void verify()}>
            Yes, verify
          </Button>
          <Button variant="secondary" size="sm" onClick={edit}>
            Edit
          </Button>
          <Button variant="ghost" size="sm" onClick={items[2]!.onSelect}>
            Delete
          </Button>
        </div>
      </div>
      {panel}
    </div>
  );
}
