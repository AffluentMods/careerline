// SPDX-License-Identifier: Apache-2.0
import { useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CheckIcon, FlagIcon } from "../../components/icons";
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
import { errorMessage } from "../../lib/api";
import {
  docItems,
  exportUrl,
  isResume,
  useAtsCheck,
  useDiff,
  useDocument,
  useMaterialsMutations,
  type AtsCheck,
  type DocDetail,
  type DocItem,
  type LetterContent,
  type ResumeEntry,
  type Review,
} from "../../lib/materials";
import { useWide } from "../../lib/useWide";
import { useProfile } from "../../lib/vault";

const BACK = { to: "/materials", label: "Back to materials" };
type Format = "pdf" | "docx";

export function DocumentPage() {
  const { id = "" } = useParams();
  const doc = useDocument(id);
  if (doc.isPending) return <FullPageLoader />;
  if (doc.isError) {
    return (
      <div className="page">
        <PageHead back={BACK} title="Document" />
        <Notice>{errorMessage(doc.error)}</Notice>
      </div>
    );
  }
  return <DocumentView key={id} doc={doc.data} />;
}

export function documentTitle(doc: Pick<DocDetail, "kind" | "is_master" | "target_title" | "title">): string {
  if (doc.is_master) return "Master resume";
  if (!doc.target_title) return doc.title;
  return `${doc.kind === "resume" ? "Resume" : "Cover letter"} for ${doc.target_title}`;
}

function DocumentView({ doc }: { doc: DocDetail }) {
  const m = useMaterialsMutations();
  const navigate = useNavigate();
  const wide = useWide();
  const [picked, setPicked] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const items = docItems(doc);
  const flagged = items.filter((i) => i.status === "flagged").length;
  const chosen = items.find((i) => i.id === picked);
  const shown = chosen ?? items.find((i) => i.status === "flagged") ?? items[0];

  const save = (format: Format) => m.attach.mutate({ id: doc.id, format });
  const more: MenuItem[] = [
    ...(flagged ? [] : [{ label: "Download Word", href: exportUrl(doc.id, "docx"), download: true }]),
    ...(doc.application_id && !flagged
      ? [
          { label: "Save PDF to the application", onSelect: () => save("pdf") },
          { label: "Save Word file to the application", onSelect: () => save("docx") },
        ]
      : []),
    ...(doc.application_id ? [{ label: "Open the application", to: `/tracker/applications/${doc.application_id}` }] : []),
    ...(doc.posting_id ? [{ label: "Open the job posting", to: `/jobs/postings/${doc.posting_id}` }] : []),
    { label: "Delete", danger: true, onSelect: () => setDeleting(true) },
  ];

  return (
    <div className="page">
      <div className="ruled doc-head">
        <PageHead
          back={BACK}
          title={documentTitle(doc)}
          sub={doc.is_master ? null : doc.target_company}
          actions={
            <>
              {isResume(doc) && !doc.is_master ? (
                <Button variant="ghost" onClick={() => setComparing(true)}>
                  Compare with master
                </Button>
              ) : null}
              {flagged ? (
                <Button disabled title="Check the marked lines first">
                  Download PDF
                </Button>
              ) : (
                <a className="btn btn-primary" href={exportUrl(doc.id, "pdf")} download>
                  Download PDF
                </a>
              )}
              <Menu label="More for this document" items={more} />
            </>
          }
        />
        {deleting ? (
          <ConfirmRow
            action="Delete"
            busy={m.remove.isPending}
            onConfirm={async () => {
              await m.remove.mutateAsync(doc.id);
              navigate("/materials");
            }}
            onCancel={() => setDeleting(false)}
          >
            Delete this document? Files you already saved to an application stay there.
          </ConfirmRow>
        ) : null}
        {m.attach.data ? (
          <Notice tone="success">
            Saved as {m.attach.data.filename} on the{" "}
            <Link to={`/tracker/applications/${m.attach.data.application_id}`}>application</Link>.
          </Notice>
        ) : null}
        {m.attach.error ? <Notice>{errorMessage(m.attach.error)}</Notice> : null}
        {doc.stale ? (
          <Notice tone="info">Your vault changed after this was made. Write a new one to include the changes.</Notice>
        ) : null}
      </div>

      <div className="split doc-split">
        <div className="paper-desk">
          <Paper doc={doc} selected={wide ? shown?.id : picked} onSelect={setPicked} />
          <p className="muted small paper-note">
            {doc.method === "ai" ? `Written by ${doc.model}` : "Built straight from your vault"}.
            {doc.kind === "cover_letter" ? " The date, greeting and sign-off are added when you download it." : ""}
          </p>
        </div>
        <aside className="split-main doc-side" aria-label="Check this document">
          {wide && shown ? (
            <section aria-label="Selected line">
              <h2 className="next-lead">Selected line</h2>
              <Line key={shown.id} doc={doc} item={shown} />
            </section>
          ) : null}
          <BeforeYouSend doc={doc} lines={items.length} flagged={flagged} onShowFlagged={setPicked} items={items} />
        </aside>
      </div>

      <SlideDrawer open={!wide && Boolean(chosen)} title="Selected line" onClose={() => setPicked(null)}>
        {chosen ? <Line key={chosen.id} doc={doc} item={chosen} /> : null}
      </SlideDrawer>
      <SlideDrawer open={comparing} wide title="Compared with your master resume" onClose={() => setComparing(false)}>
        <Compare doc={doc} />
      </SlideDrawer>
    </div>
  );
}

// --- the page as it will look ------------------------------------------------------------------

interface PaperProps {
  doc: DocDetail;
  selected: string | null | undefined;
  onSelect: (id: string) => void;
}

function Paper({ doc, selected, onSelect }: PaperProps) {
  const profile = useProfile();
  const p = profile.data;
  const line = (item: DocItem) => (
    <button
      type="button"
      className={`paper-line${item.status === "flagged" ? " is-flagged" : ""}`}
      aria-pressed={selected === item.id}
      onClick={() => onSelect(item.id)}
    >
      {item.text}
      {item.status === "flagged" ? <span className="sr-only"> (needs a check)</span> : null}
    </button>
  );
  return (
    <article className="paper" aria-label="Preview">
      <header>
        <p className="paper-name">{p?.full_name || "Your name"}</p>
        <p>{[p?.location_text, p?.email, p?.phone].filter(Boolean).join(", ")}</p>
      </header>
      {isResume(doc) ? (
        <ResumeSheet doc={doc} line={line} />
      ) : (
        (doc.content as LetterContent).paragraphs.map((item) => (
          <div key={item.id} className="paper-par">
            {line(item)}
          </div>
        ))
      )}
    </article>
  );
}

function ResumeSheet({ doc, line }: { doc: DocDetail; line: (item: DocItem) => ReactNode }) {
  if (!isResume(doc)) return null;
  const c = doc.content;
  const entry = (e: ResumeEntry, name: string) => (
    <div key={e.fact_id} className="paper-entry">
      <div className="paper-entry-head">
        <strong>{name}</strong>
        <span>{e.dates.replace(/ [\u2013\u2014] /g, " to ")}</span>
      </div>
      {e.bullets.length ? (
        <ul>
          {e.bullets.map((b) => (
            <li key={b.id}>{line(b)}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
  return (
    <>
      {c.summary ? <Block title="Summary">{line(c.summary)}</Block> : null}
      {c.experience.length ? (
        <Block title="Experience">
          {c.experience.map((e) => entry(e, [e.title, e.employer].filter(Boolean).join(", ")))}
        </Block>
      ) : null}
      {c.projects.length ? (
        <Block title="Projects">{c.projects.map((e) => entry(e, [e.name, e.role].filter(Boolean).join(", ")))}</Block>
      ) : null}
      {c.education.length ? (
        <Block title="Education">
          {c.education.map((e) => (
            <p key={e.fact_id}>{e.text}</p>
          ))}
        </Block>
      ) : null}
      {c.certifications.length ? (
        <Block title="Certifications">
          {c.certifications.map((e) => (
            <p key={e.fact_id}>{e.text}</p>
          ))}
        </Block>
      ) : null}
      {c.skills.length ? (
        <Block title="Skills">
          {c.skills.map((g) => (
            <p key={g.category}>
              {g.category ? <strong>{g.category}: </strong> : null}
              {g.names.join(", ")}
            </p>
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

function Line({ doc, item }: { doc: DocDetail; item: DocItem }) {
  const m = useMaterialsMutations();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.text);
  const patch = async (action: "approve" | "edit" | "remove") => {
    try {
      await m.patchItem.mutateAsync({ docId: doc.id, itemId: item.id, action, text });
      setEditing(false);
    } catch {
      // shown below
    }
  };
  const busy = (action: string) => m.patchItem.isPending && m.patchItem.variables?.action === action;
  const facts = item.fact_ids.length;

  return (
    <div className="stack-sm doc-line">
      {editing ? (
        <>
          <TextAreaField
            label="Edit line"
            rows={4}
            maxLength={2000}
            value={text}
            hint="It's checked against your vault again when you save."
            onChange={(e) => setText(e.target.value)}
          />
          <div className="row">
            <Button size="sm" busy={busy("edit")} disabled={!text.trim()} onClick={() => void patch("edit")}>
              Save line
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setText(item.text);
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <p>{item.text}</p>
      )}

      {item.status === "flagged" ? (
        <div className="ask">
          <p className="line-state">
            <FlagIcon />
            Not backed by your vault
          </p>
          {item.reason ? <p className="small">{item.reason}</p> : null}
        </div>
      ) : (
        <div className="next">
          <p className="line-state">
            <CheckIcon />
            {item.status === "approved"
              ? "Approved by you"
              : `Backed by ${facts} vault fact${facts === 1 ? "" : "s"}`}
          </p>
          {item.fact_ids.map((id) => (
            <p key={id} className="small">
              {doc.sources[id] ?? "A fact that's no longer in your vault"}
            </p>
          ))}
        </div>
      )}

      {editing ? null : (
        <div className="row">
          {item.status === "flagged" ? (
            <Button size="sm" busy={busy("approve")} onClick={() => void patch("approve")}>
              It&apos;s true, keep it
            </Button>
          ) : null}
          <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
            Edit line
          </Button>
          <Button variant="ghost" size="sm" busy={busy("remove")} onClick={() => void patch("remove")}>
            Remove line
          </Button>
        </div>
      )}
      {m.patchItem.error ? <Notice>{errorMessage(m.patchItem.error)}</Notice> : null}
    </div>
  );
}

// --- before you send it ---------------------------------------------------------------------------

function BeforeYouSend({
  doc,
  lines,
  flagged,
  items,
  onShowFlagged,
}: {
  doc: DocDetail;
  lines: number;
  flagged: number;
  items: DocItem[];
  onShowFlagged: (id: string) => void;
}) {
  const m = useMaterialsMutations();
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
          <DoneMark done={!flagged} />
          <div className="grow">
            <div className="row-title">Fact check</div>
            <div className="muted small">
              {flagged
                ? `${flagged} of ${lines} lines ${flagged === 1 ? "isn't" : "aren't"} backed yet`
                : lines === 1
                  ? "The line is backed"
                  : `All ${lines} lines are backed`}
            </div>
          </div>
          {flagged ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onShowFlagged(items.find((i) => i.status === "flagged")!.id)}
            >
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
              {check.isError ? <Notice>{errorMessage(check.error)}</Notice> : null}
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
                {reviewed ? reviewSentence(review!) : "An AI reads it like a recruiter and tightens weak lines"}
              </div>
            </div>
            <Button
              variant="secondary"
              size="sm"
              aria-label={reviewed ? "Review again" : "Get a second opinion"}
              busy={m.review.isPending}
              onClick={() => m.review.mutate(doc.id)}
            >
              {reviewed ? "Again" : "Get"}
            </Button>
          </li>
        ) : null}
        {hasJob && (review || m.review.error) ? (
          <li>
            <div className="grow stack-sm">
              {m.review.error ? <Notice>{errorMessage(m.review.error)}</Notice> : null}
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
  if (diff.isError) return <Notice>{errorMessage(diff.error)}</Notice>;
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
