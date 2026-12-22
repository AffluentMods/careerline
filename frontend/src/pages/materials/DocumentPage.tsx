// SPDX-License-Identifier: Apache-2.0
import { useState, type MouseEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { AiError } from "../../components/AiError";
import { CheckIcon, FlagIcon, PlusIcon } from "../../components/icons";
import { LoadError, StaleNotice } from "../../components/Load";
import { Menu, type MenuItem } from "../../components/Menu";
import { PageHead } from "../../components/PageHead";
import {
  Button,
  ConfirmRow,
  DoneMark,
  FullPageLoader,
  Notice,
  SlideDrawer,
  TextAreaField,
} from "../../components/ui";
import { useAiSettings } from "../../lib/ai";
import { errorMessage } from "../../lib/api";
import { useDraft } from "../../lib/drafts";
import {
  docRows,
  documentTitle,
  exportUrl,
  headingText,
  isResume,
  materialsKeys,
  needsCheck,
  shownRows,
  useAtsCheck,
  useDiff,
  useDocument,
  useExport,
  useMaterialsMutations,
  type AtsCheck,
  type DocDetail,
  type DocRow,
  type ItemAction,
  type LetterContent,
  type ResumeEntry,
  type Review,
} from "../../lib/materials";
import { useUndo } from "../../lib/undo";
import { useLeave } from "../../lib/unsaved";
import { usePhone, useWide } from "../../lib/useWide";
import { useProfile } from "../../lib/vault";
import { AddDrawer } from "./AddDrawer";
import { RenameDrawer } from "./RenameDrawer";

const BACK = { to: "/materials", label: "Back to materials" };
type Format = "pdf" | "docx";

/** Rows of a document share their ids with vault facts, so what's being removed is kept apart. */
const undoId = (docId: string, rowId: string) => `${docId}:${rowId}`;

export function DocumentPage() {
  const { id = "" } = useParams();
  const doc = useDocument(id);
  if (doc.isPending) return <FullPageLoader />;
  if (!doc.data) {
    return (
      <div className="page">
        <PageHead back={BACK} title="Document" />
        <LoadError error={doc.error} onRetry={doc.refetch} />
      </div>
    );
  }
  return <DocumentView key={id} doc={doc.data} notice={<StaleNotice query={doc} />} />;
}

function DocumentView({ doc, notice }: { doc: DocDetail; notice: ReactNode }) {
  const m = useMaterialsMutations();
  const navigate = useNavigate();
  const wide = useWide();
  const phone = usePhone();
  const undo = useUndo();
  const file = useExport();
  const leave = useLeave();
  const [picked, setPicked] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);

  const isGone = (rowId: string) => undo.isGone(undoId(doc.id, rowId));
  const rows = docRows(doc).filter((r) => !isGone(r.id) && !(r.parent && isGone(r.parent)));
  const onPage = shownRows(rows);
  const toCheck = onPage.filter(needsCheck);
  const blocked = toCheck.length > 0;
  const chosen = rows.find((r) => r.id === picked);
  const shown = chosen ?? toCheck[0] ?? rows[0];
  // Another line opens in the same place, so an edit that isn't saved gets asked about first.
  const pick = (id: string) => (id === shown?.id ? setPicked(id) : leave(() => setPicked(id)));

  function removeRow(row: DocRow) {
    setPicked(null);
    undo.remove({
      id: undoId(doc.id, row.id),
      text: row.what === "line" ? "Line removed." : "Removed from this document.",
      path: `/materials/documents/${doc.id}/items/${encodeURIComponent(row.id)}`,
      body: { action: "remove", text: "" },
      refresh: [materialsKeys.all],
    });
  }

  function download(e: MouseEvent) {
    // Opening it in a new tab still works the usual way.
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    void file.start(doc.id, "pdf");
  }

  const save = (format: Format) => m.attach.mutate({ id: doc.id, format });
  const compare = isResume(doc) && !doc.is_master;
  const more: MenuItem[] = [
    ...(blocked ? [] : [{ label: "Download Word", onSelect: () => void file.start(doc.id, "docx") }]),
    ...(doc.application_id && !blocked
      ? [
          { label: "Save PDF to the application", onSelect: () => save("pdf") },
          { label: "Save Word file to the application", onSelect: () => save("docx") },
        ]
      : []),
    ...(compare && phone ? [{ label: "Compare with master", onSelect: () => setComparing(true) }] : []),
    ...(doc.application_id ? [{ label: "Open the application", to: `/tracker/applications/${doc.application_id}` }] : []),
    ...(doc.posting_id ? [{ label: "Open the job posting", to: `/jobs/postings/${doc.posting_id}` }] : []),
    { label: "Rename", onSelect: () => setRenaming(true) },
    { label: "Delete", danger: true, onSelect: () => setDeleting(true) },
  ];
  const panel = (row: DocRow) => (
    <RowPanel key={row.id} doc={doc} row={row} onEdit={() => setPicked(row.id)} onRemove={() => removeRow(row)} />
  );

  return (
    <div className="page">
      <div className="ruled doc-head">
        <PageHead
          back={BACK}
          title={documentTitle(doc)}
          sub={
            [doc.is_master ? "" : doc.target_company, doc.version_label ? `version ${doc.version_label}` : ""]
              .filter(Boolean)
              .join(", ") || null
          }
          actions={
            <>
              {compare && !phone ? (
                <Button variant="ghost" onClick={() => setComparing(true)}>
                  Compare with master
                </Button>
              ) : null}
              {blocked ? (
                <Button disabled title="Check the marked lines first">
                  Download PDF
                </Button>
              ) : (
                <a
                  className="btn btn-primary"
                  href={exportUrl(doc.id, "pdf")}
                  download
                  aria-disabled={file.busy || undefined}
                  onClick={download}
                >
                  {file.busy ? <span className="spinner" aria-hidden="true" /> : null}
                  Download PDF
                </a>
              )}
              <Menu label="More for this document" items={more} />
            </>
          }
        />
        {notice}
        {deleting ? (
          <ConfirmRow
            action="Delete"
            busy={m.remove.isPending}
            onConfirm={() => m.remove.mutate(doc.id, { onSuccess: () => navigate("/materials") })}
            onCancel={() => setDeleting(false)}
          >
            Delete this document? Files you already saved to an application stay there.
          </ConfirmRow>
        ) : null}
        {m.remove.error ? <Notice>{errorMessage(m.remove.error)}</Notice> : null}
        {file.error ? <Notice>{errorMessage(file.error)}</Notice> : null}
        {m.attach.data ? (
          <Notice tone="success">
            Saved as {m.attach.data.filename} on the{" "}
            <Link to={`/tracker/applications/${m.attach.data.application_id}`}>application</Link>.
          </Notice>
        ) : null}
        {m.attach.error ? <Notice>{errorMessage(m.attach.error)}</Notice> : null}
        {onPage.some((r) => r.stale) ? (
          <Notice tone="info">Your vault changed after this was made. The marked lines need another look.</Notice>
        ) : doc.stale && !doc.stale_count ? (
          <Notice tone="info">Your vault changed after this was made. Write a new one to include the changes.</Notice>
        ) : null}
      </div>

      <div className="split doc-split">
        <div className="paper-desk">
          <Paper doc={doc} rows={rows} selected={wide ? shown?.id : picked} onSelect={pick} />
          <div className="paper-add">
            <Button variant="secondary" size="sm" onClick={() => setAdding(true)}>
              <PlusIcon />
              {isResume(doc) ? "Add to this resume" : "Add a paragraph"}
            </Button>
          </div>
          <p className="muted small paper-note">
            {doc.method === "ai" ? `Written by ${doc.model}` : "Built straight from your vault"}.
            {doc.kind === "cover_letter" ? " The date, greeting and sign-off are added when you download it." : ""}
          </p>
        </div>
        <aside className="split-main doc-side" aria-label="Check this document">
          {wide && shown ? (
            <section aria-label="Selected line">
              <h2 className="next-lead">Selected line</h2>
              {panel(shown)}
            </section>
          ) : null}
          <BeforeYouSend
            doc={doc}
            lines={onPage.filter((r) => r.what === "line").length}
            toCheck={toCheck}
            onShow={pick}
          />
        </aside>
      </div>

      <SlideDrawer open={!wide && Boolean(chosen)} title="Selected line" onClose={() => setPicked(null)}>
        {chosen ? panel(chosen) : null}
      </SlideDrawer>
      <SlideDrawer open={comparing} wide title="Compared with your master resume" onClose={() => setComparing(false)}>
        <Compare doc={doc} />
      </SlideDrawer>
      <AddDrawer doc={doc} open={adding} onClose={() => setAdding(false)} />
      <RenameDrawer doc={{ id: doc.id, title: doc.title }} open={renaming} onClose={() => setRenaming(false)} />
    </div>
  );
}

// --- the page as it will look ------------------------------------------------------------------

interface PaperProps {
  doc: DocDetail;
  rows: DocRow[];
  selected: string | null | undefined;
  onSelect: (id: string) => void;
}

type Pick = (id: string | undefined, content: ReactNode) => ReactNode;

function Paper({ doc, rows, selected, onSelect }: PaperProps) {
  const profile = useProfile();
  const p = profile.data;
  const byId = new Map(rows.map((r) => [r.id, r]));
  /** Something on the page that can be picked. Nothing at all while its removal can still be undone. */
  const pick: Pick = (id, content) => {
    if (!id) return content;
    const row = byId.get(id);
    if (!row) return null;
    const check = needsCheck(row) && !row.hidden;
    return (
      <button
        type="button"
        className={`paper-line${check ? " is-flagged" : ""}${row.hidden ? " is-hidden" : ""}`}
        aria-pressed={selected === id}
        onClick={() => onSelect(id)}
      >
        {content}
        {row.hidden ? (
          <span className="paper-tag">Hidden</span>
        ) : check ? (
          <span className="sr-only"> (needs a check)</span>
        ) : null}
      </button>
    );
  };
  return (
    <article className="paper" aria-label="Preview">
      <header>
        <p className="paper-name">{p?.full_name || "Your name"}</p>
        <p>{[p?.location_text, p?.email, p?.phone].filter(Boolean).join(", ")}</p>
      </header>
      {isResume(doc) ? (
        <ResumeSheet doc={doc} pick={pick} has={(id) => !id || byId.has(id)} />
      ) : (
        (doc.content as LetterContent).paragraphs.map((item) => (
          <div key={item.id} className="paper-par">
            {pick(item.id, item.text)}
          </div>
        ))
      )}
    </article>
  );
}

function ResumeSheet({ doc, pick, has }: { doc: DocDetail; pick: Pick; has: (id: string | undefined) => boolean }) {
  if (!isResume(doc)) return null;
  const c = doc.content;
  const kept = <T extends { id?: string }>(list: T[]) => list.filter((x) => has(x.id));
  const entry = (e: ResumeEntry) => {
    const bullets = kept(e.bullets);
    return (
      <div key={e.fact_id} className="paper-entry">
        {pick(
          e.id,
          <span className="paper-entry-head">
            <strong>{headingText(e)}</strong>
            <span>{e.dates.replace(/ [\u2013\u2014] /g, " to ")}</span>
          </span>,
        )}
        {bullets.length ? (
          <ul>
            {bullets.map((b) => (
              <li key={b.id}>{pick(b.id, b.text)}</li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  };
  const experience = kept(c.experience);
  const projects = kept(c.projects);
  const skills = kept(c.skills);
  return (
    <>
      {c.summary && has(c.summary.id) ? <Block title="Summary">{pick(c.summary.id, c.summary.text)}</Block> : null}
      {experience.length ? <Block title="Experience">{experience.map(entry)}</Block> : null}
      {projects.length ? <Block title="Projects">{projects.map(entry)}</Block> : null}
      {(["education", "certifications"] as const).map((section) =>
        kept(c[section]).length ? (
          <Block key={section} title={section === "education" ? "Education" : "Certifications"}>
            {kept(c[section]).map((e) => (
              <div key={e.fact_id}>{pick(e.id, e.text)}</div>
            ))}
          </Block>
        ) : null,
      )}
      {skills.length ? (
        <Block title="Skills">
          {skills.map((g) => (
            <div key={g.id ?? g.category}>
              {pick(
                g.id,
                <>
                  {g.category ? <strong>{g.category}: </strong> : null}
                  {g.names.join(", ")}
                </>,
              )}
            </div>
          ))}
        </Block>
      ) : null}
    </>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

// --- one line and the facts behind it ------------------------------------------------------------

function RowPanel({
  doc,
  row,
  onEdit,
  onRemove,
}: {
  doc: DocDetail;
  row: DocRow;
  /** Keeps this line in view while it's being changed. */
  onEdit: () => void;
  onRemove: () => void;
}) {
  const m = useMaterialsMutations();
  const draft = useDraft(`doc-${doc.id}-${row.id}`, row.text);
  const [editing, setEditing] = useState(draft.restored && row.what === "line");
  const target = { docId: doc.id, itemId: row.id };
  const item = row.item;
  const thing = row.what === "line" ? "line" : row.what === "skills" ? "group" : "heading";

  async function saveText() {
    try {
      await m.patchItem.mutateAsync({ ...target, action: "edit", text: draft.value });
      draft.done();
      setEditing(false);
    } catch {
      // shown below
    }
  }
  const act = (action: ItemAction) => m.patchItem.mutate({ ...target, action });
  const busy = (action: ItemAction) => m.patchItem.isPending && m.patchItem.variables?.action === action;
  const move = (direction: "up" | "down") => {
    onEdit();
    m.moveItem.mutate({ ...target, direction });
  };
  const moving = (way: "up" | "down") => m.moveItem.isPending && m.moveItem.variables?.direction === way;
  const error = m.patchItem.error ?? m.moveItem.error;

  return (
    <div className="stack-sm doc-line">
      {editing ? (
        <>
          <TextAreaField
            label="Edit line"
            rows={4}
            maxLength={2000}
            value={draft.value}
            hint="It's checked against your vault again when you save."
            onChange={(e) => draft.set(e.target.value)}
          />
          <div className="row">
            <Button size="sm" busy={busy("edit")} disabled={!draft.value.trim()} onClick={() => void saveText()}>
              Save line
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                draft.reset();
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <p>{row.text}</p>
      )}

      {needsCheck(row) ? (
        <div className="ask">
          <p className="line-state">
            <FlagIcon />
            {row.stale ? "Your vault changed since" : "Not backed by your vault"}
          </p>
          {item?.reason ? <p className="small">{item.reason}</p> : null}
        </div>
      ) : item ? (
        <div className="next">
          <p className="line-state">
            <CheckIcon />
            {item.status === "approved"
              ? "Approved by you"
              : `Backed by ${item.fact_ids.length} vault fact${item.fact_ids.length === 1 ? "" : "s"}`}
          </p>
          {item.fact_ids.map((id) => (
            <p key={id} className="small">
              {doc.sources[id] ?? "A fact that's no longer in your vault"}
            </p>
          ))}
        </div>
      ) : (
        <p className="muted small">
          This comes straight from your vault. To change the words, <Link to={`/vault/${row.section}`}>edit it there</Link>.
        </p>
      )}
      {row.hidden ? <p className="muted small">Hidden: it stays here but isn&apos;t in the file.</p> : null}

      {editing ? null : (
        <>
          <div className="row">
            {needsCheck(row) ? (
              <Button size="sm" busy={busy("approve")} onClick={() => act("approve")}>
                {item ? <>It&apos;s true, keep it</> : "Update from your vault"}
              </Button>
            ) : null}
            {item ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  onEdit();
                  setEditing(true);
                }}
              >
                Edit line
              </Button>
            ) : null}
            {row.hidden ? (
              <Button variant="secondary" size="sm" busy={busy("restore")} onClick={() => act("restore")}>
                Show in the file
              </Button>
            ) : (
              <Button variant="ghost" size="sm" busy={busy("hide")} onClick={() => act("hide")}>
                Hide {thing}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={onRemove}>
              Remove {thing}
            </Button>
          </div>
          {row.canMove && !(row.first && row.last) ? (
            <div className="row">
              <Button variant="ghost" size="sm" busy={moving("up")} disabled={row.first} onClick={() => move("up")}>
                Move up
              </Button>
              <Button variant="ghost" size="sm" busy={moving("down")} disabled={row.last} onClick={() => move("down")}>
                Move down
              </Button>
            </div>
          ) : null}
        </>
      )}
      {error ? <Notice>{errorMessage(error)}</Notice> : null}
    </div>
  );
}

// --- before you send it ---------------------------------------------------------------------------

function BeforeYouSend({
  doc,
  lines,
  toCheck,
  onShow,
}: {
  doc: DocDetail;
  lines: number;
  toCheck: DocRow[];
  onShow: (id: string) => void;
}) {
  const m = useMaterialsMutations();
  const ai = useAiSettings();
  const aiOff = ai.data?.provider === "none";
  const flagged = toCheck.filter((r) => r.flagged && !r.stale).length;
  const stale = toCheck.length - flagged;
  const [format, setFormat] = useState<Format | null>(null);
  const check = useAtsCheck(doc.id, format ?? "pdf", format !== null);
  const review = doc.content.review;
  const reviewed = Boolean(review && !review.error);
  const hasJob = Boolean(doc.posting_id || doc.application_id);
  const failing = check.data?.checks.filter((c) => !c.ok).length ?? 0;

  return (
    <section className="doc-checks">
      <h2>Before you send it</h2>
      <ul className="rows">
        <li>
          <DoneMark done={!toCheck.length} />
          <div className="grow">
            <div className="row-title">Fact check</div>
            <div className="muted small">
              {toCheck.length
                ? [
                    flagged ? `${flagged} of ${lines} lines ${flagged === 1 ? "isn't" : "aren't"} backed yet` : "",
                    stale ? `${stale} changed in your vault` : "",
                  ]
                    .filter(Boolean)
                    .join(", ")
                : lines === 1
                  ? "The line is backed"
                  : `All ${lines} lines are backed`}
            </div>
          </div>
          {toCheck[0] ? (
            <Button variant="secondary" size="sm" onClick={() => onShow(toCheck[0]!.id)}>
              Show
            </Button>
          ) : null}
        </li>
        <li>
          <DoneMark done={Boolean(check.data) && !failing} />
          <div className="grow">
            <div className="row-title">Screening software check</div>
            <div className="muted small">
              {check.isFetching
                ? "Reading the file"
                : check.data
                  ? failing
                    ? `${failing} thing${failing === 1 ? "" : "s"} to fix in the ${check.data.format === "pdf" ? "PDF" : "Word file"}`
                    : `The ${check.data.format === "pdf" ? "PDF" : "Word file"} reads well`
                  : "Reads the PDF the way they do"}
            </div>
          </div>
          {format === null ? (
            <Button variant="secondary" size="sm" aria-label="Check the PDF" onClick={() => setFormat("pdf")}>
              Run
            </Button>
          ) : null}
        </li>
        {check.isError || check.data ? (
          <li>
            <div className="grow stack-sm">
              {check.isError ? <LoadError error={check.error} onRetry={check.refetch} /> : null}
              {check.data ? <AtsResult result={check.data} /> : null}
              <button
                type="button"
                className="link-btn"
                onClick={() => setFormat(format === "docx" ? "pdf" : "docx")}
              >
                Check the {format === "docx" ? "PDF" : "Word file"} instead
              </button>
            </div>
          </li>
        ) : null}
        {hasJob ? (
          <li>
            <DoneMark done={reviewed} />
            <div className="grow">
              <div className="row-title">Second opinion</div>
              <div className="muted small">
                {reviewed
                  ? reviewSentence(review!)
                  : aiOff
                    ? "Needs AI, which is off. It reads this like a recruiter and tightens weak lines."
                    : "An AI reads it like a recruiter and tightens weak lines"}
              </div>
            </div>
            {aiOff ? (
              <Link className="btn btn-secondary btn-sm" to="/settings/ai" aria-label="Set up AI">
                Set up
              </Link>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                aria-label={reviewed ? "Review again" : "Get a second opinion"}
                busy={m.review.isPending}
                onClick={() => m.review.mutate(doc.id)}
              >
                {reviewed ? "Again" : "Get"}
              </Button>
            )}
          </li>
        ) : null}
        {hasJob && (review || m.review.error) ? (
          <li>
            <div className="grow stack-sm">
              {m.review.error ? <AiError error={m.review.error} /> : null}
              {review ? <ReviewResult review={review} /> : null}
            </div>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

function reviewSentence(review: Review): string {
  const changes = review.changes?.length ?? 0;
  return changes ? `${changes} line${changes === 1 ? "" : "s"} improved` : "No lines needed changing";
}

function ReviewResult({ review }: { review: Review }) {
  const changes = review.changes ?? [];
  const thrown = review.discarded?.length ?? 0;
  const canAdd = (review.missing ?? []).filter((x) => x.supported);
  const gaps = (review.missing ?? []).filter((x) => !x.supported);
  if (review.error) return <Notice tone="info">The review didn&apos;t run: {review.error}</Notice>;
  return (
    <>
      {review.summary ? <p>{review.summary}</p> : null}
      {thrown ? (
        <p className="muted small">
          {thrown} suggestion{thrown === 1 ? " was" : "s were"} thrown away for adding things your facts don&apos;t say.
        </p>
      ) : null}
      {changes.length ? (
        <details>
          <summary>What changed</summary>
          <ul className="stack-sm details-body">
            {changes.map((c) => (
              <li key={c.item_id}>
                <del>{c.before}</del>
                <br />
                <ins>{c.after}</ins>
                {c.why ? <div className="muted small">{c.why}</div> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {canAdd.length ? (
        <p>
          <strong>The job asks for these, and your facts back them:</strong> {canAdd.map((x) => x.requirement).join(", ")}.
          Consider making them visible.
        </p>
      ) : null}
      {gaps.length ? (
        <p>
          <strong>Real gaps,</strong> not in your facts, so not added: {gaps.map((x) => x.requirement).join(", ")}.
        </p>
      ) : null}
    </>
  );
}

function AtsResult({ result: r }: { result: AtsCheck }) {
  const k = r.keywords;
  return (
    <>
      <ul className="stack-sm">
        {r.checks.map((c) => (
          <li key={c.id} className={`ats-check ${c.ok ? "text-ok" : "due"}`}>
            {c.ok ? <CheckIcon /> : <FlagIcon />}
            <span>
              <span className="sr-only">{c.ok ? "Passed: " : "Needs fixing: "}</span>
              {c.label}
              {c.detail ? <span className="muted small ats-detail">{c.detail.replace(" → ", ", ")}</span> : null}
            </span>
          </li>
        ))}
      </ul>
      {k ? (
        <>
          <p>
            <strong>Keyword match: {k.score ?? 0}%</strong>{" "}
            <span className="muted">
              ({k.covered.length} of {k.total} terms from the posting)
            </span>
          </p>
          {k.could_add.length ? (
            <p>
              <strong>In your vault but not on this page:</strong> {k.could_add.join(", ")}
            </p>
          ) : null}
          {k.gaps.length ? (
            <p className="muted">
              <strong>Not in your facts,</strong> so don&apos;t add them unless they&apos;re true: {k.gaps.join(", ")}
            </p>
          ) : null}
        </>
      ) : null}
      {r.flagged ? (
        <p className="muted small">
          Checked with {r.flagged} unbacked line{r.flagged === 1 ? "" : "s"} included.
        </p>
      ) : null}
      <details>
        <summary>What the software reads</summary>
        <pre className="diff">{r.text}</pre>
      </details>
    </>
  );
}

function Compare({ doc }: { doc: DocDetail }) {
  const diff = useDiff(doc.id, true);
  if (diff.isPending) return <FullPageLoader />;
  if (!diff.data) return <LoadError error={diff.error} onRetry={diff.refetch} />;
  const { added, removed, ops } = diff.data;
  return (
    <>
      <p className="muted">
        {added} line{added === 1 ? "" : "s"} added, {removed} left out.
      </p>
      <pre className="diff" tabIndex={0}>
        {ops.map((o, i) => (
          <span key={i} className={`diff-${o.op}`}>
            {o.op === "added" ? "+ " : o.op === "removed" ? "- " : "  "}
            {o.text}
            {"\n"}
          </span>
        ))}
      </pre>
    </>
  );
}
