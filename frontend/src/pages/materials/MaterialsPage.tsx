// SPDX-License-Identifier: Apache-2.0
import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AiError } from "../../components/AiError";
import { PlusIcon } from "../../components/icons";
import { LoadError, StaleNotice } from "../../components/Load";
import { Menu, type MenuItem } from "../../components/Menu";
import { PageHead } from "../../components/PageHead";
import { PickJob } from "../../components/PickJob";
import { Button, FullPageLoader, Notice } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { documentTitle, useDocuments, useExport, useMaterialsMutations, type DocSummary } from "../../lib/materials";
import { formatAgoTime, sentenceCase } from "../../lib/tracker";
import { groupVersions, jobKey } from "../../lib/versions";
import { RenameDrawer } from "./RenameDrawer";

/** "2 resumes and 1 cover letter, all ready to send." */
export function materialsSentence(docs: Pick<DocSummary, "kind" | "flagged" | "stale_count">[]): string {
  if (!docs.length) return "Resumes and cover letters built only from your verified vault facts.";
  const count = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? "" : "s"}` : "");
  const resumes = docs.filter((d) => d.kind === "resume").length;
  const made = [count(resumes, "resume"), count(docs.length - resumes, "cover letter")].filter(Boolean).join(" and ");
  const flagged = docs.filter((d) => d.flagged || d.stale_count).length;
  if (!flagged) return `${made}, ${docs.length > 1 ? "all " : ""}ready to send.`;
  return `${made}. ${flagged} ${flagged === 1 ? "has" : "have"} lines to check before you send ${flagged === 1 ? "it" : "them"}.`;
}

export function MaterialsPage() {
  const docs = useDocuments();
  const m = useMaterialsMutations();
  const navigate = useNavigate();
  const items = docs.data ?? [];
  const hasMaster = items.some((d) => d.is_master);
  const groups = groupVersions(items, (d) => `${d.kind}|${d.is_master ? "master" : jobKey(d)}`);
  const [picking, setPicking] = useState(false);
  const [renaming, setRenaming] = useState<DocSummary | null>(null);
  const file = useExport();
  const making = m.generate.isPending ? m.generate.variables : undefined;

  async function write(kind: DocSummary["kind"], applicationId: string) {
    try {
      const doc = await m.generate.mutateAsync({ kind, method: "rules", application_id: applicationId });
      navigate(`/materials/${doc.id}`);
    } catch {
      // shown below
    }
  }

  async function buildMaster() {
    try {
      const doc = await m.generate.mutateAsync({ kind: "resume", method: "rules" });
      navigate(`/materials/${doc.id}`);
    } catch {
      // shown below
    }
  }

  return (
    <div className="page">
      <PageHead
        inBar
        title="Materials"
        sub={docs.data ? materialsSentence(items) : null}
        actions={
          <>
            <Button variant="secondary" busy={making?.kind === "resume" && !making.application_id} onClick={() => void buildMaster()}>
              Build master resume
            </Button>
            <Button onClick={() => setPicking(true)}>
              <PlusIcon />
              Write for a job
            </Button>
          </>
        }
      />
      {m.generate.error && !picking ? <AiError error={m.generate.error} /> : null}
      {file.error ? <Notice>{errorMessage(file.error)}</Notice> : null}
      {docs.isPending ? <FullPageLoader /> : null}
      {docs.isError && !docs.data ? <LoadError error={docs.error} onRetry={docs.refetch} /> : null}
      <StaleNotice query={docs} />

      {items.length ? (
        <div className="table-wrap">
          <table className="data-table stacks">
            <thead>
              <tr>
                <th scope="col">Document</th>
                <th scope="col">For</th>
                <th scope="col">Fact check</th>
                <th scope="col">Made</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            {groups.map((g) => (
              <DocumentGroup
                key={g.key}
                latest={g.latest}
                older={g.older}
                onRename={setRenaming}
                onDownload={(d, format) => void file.start(d.id, format)}
              />
            ))}
          </table>
        </div>
      ) : null}

      {docs.data && !hasMaster ? (
        <section className="panel master-note">
          <h2>You don&apos;t have a master resume yet</h2>
          <p className="muted">
            It holds everything verified in your vault. Each job&apos;s version can then be compared against it.
          </p>
        </section>
      ) : null}

      <PickJob
        open={picking}
        title="Write for a job"
        about="Pick the job first. It's written from your verified facts, with the ones the posting asks for on top."
        error={m.generate.error ? <AiError error={m.generate.error} /> : null}
        onClose={() => setPicking(false)}
        actions={(app) =>
          (["resume", "cover_letter"] as const).map((kind) => (
            <Button
              key={kind}
              variant="secondary"
              size="sm"
              busy={making?.application_id === app.id && making.kind === kind}
              disabled={m.generate.isPending}
              aria-label={`Write a ${kind === "resume" ? "resume" : "cover letter"} for ${app.title}`}
              onClick={() => void write(kind, app.id)}
            >
              {kind === "resume" ? "Resume" : "Letter"}
            </Button>
          ))
        }
      />
      {renaming ? <RenameDrawer key={renaming.id} doc={renaming} open onClose={() => setRenaming(null)} /> : null}
    </div>
  );
}

interface RowActions {
  onRename: (doc: DocSummary) => void;
  onDownload: (doc: DocSummary, format: "pdf" | "docx") => void;
}

/** The newest one for a job. Older versions wait behind a button. */
function DocumentGroup({ latest, older, ...actions }: { latest: DocSummary; older: DocSummary[] } & RowActions) {
  const [open, setOpen] = useState(false);
  return (
    <tbody>
      <DocumentRow doc={latest} mark={older.length > 0} {...actions}>
        {older.length ? (
          <button type="button" className="link-btn small" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide" : "Show"} {older.length} older version{older.length === 1 ? "" : "s"}
          </button>
        ) : null}
      </DocumentRow>
      {open ? older.map((d) => <DocumentRow key={d.id} doc={d} old {...actions} />) : null}
    </tbody>
  );
}

function DocumentRow({
  doc: d,
  mark,
  old,
  children,
  onRename,
  onDownload,
}: {
  doc: DocSummary;
  /** Say that this is the newest of several. */
  mark?: boolean;
  old?: boolean;
  children?: ReactNode;
} & RowActions) {
  const plain = d.is_master ? "Master resume" : d.kind === "resume" ? "Resume" : "Cover letter";
  // A name the user gave it. Without one, the column beside it already says which job it's for.
  const given = documentTitle(d);
  const named = given !== plain && given !== `${plain} for ${d.target_title}`;
  const job = d.target_title || (d.is_master ? "Any job" : d.title);
  const check = d.flagged + (d.stale_count ?? 0);
  const downloads: MenuItem[] = [
    { label: "Download PDF", onSelect: () => onDownload(d, "pdf") },
    { label: "Download Word", onSelect: () => onDownload(d, "docx") },
  ];
  return (
    <tr className={old ? "is-older" : undefined}>
      <td>
        <div className="doc-name">
          <span className="doc-thumb" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
          </span>
          <div>
            <div className="row">
              <Link to={`/materials/${d.id}`} className="row-title">
                {named ? given : plain}
              </Link>
              {mark ? <span className="badge">Latest</span> : null}
            </div>
            {named || d.version_label ? (
              <div className="muted small">
                {[named ? plain : "", d.version_label ? `version ${d.version_label}` : ""].filter(Boolean).join(", ")}
              </div>
            ) : null}
            {children}
          </div>
        </div>
      </td>
      <td>
        {d.posting_id ? <Link to={`/jobs/postings/${d.posting_id}`}>{job}</Link> : job}
        {d.target_company ? <div className="muted small">{d.target_company}</div> : null}
      </td>
      <td>
        {check ? (
          <span className="badge badge-warn">
            {check} line{check === 1 ? "" : "s"} to check
          </span>
        ) : (
          <span className="badge badge-ok">Every line backed</span>
        )}
        {d.stale ? <div className="muted small">Your vault changed since</div> : null}
      </td>
      <td>{sentenceCase(formatAgoTime(d.created_at))}</td>
      <td className="cell-action">
        <div className="row nowrap">
          {check ? (
            <Link className="btn btn-secondary btn-sm" to={`/materials/${d.id}`}>
              Check
            </Link>
          ) : (
            <Menu
              label={`Download ${plain.toLowerCase()} for ${job}`}
              items={downloads}
              className="btn btn-secondary btn-sm"
            >
              Download
            </Menu>
          )}
          <Menu
            label={`More for ${plain.toLowerCase()} for ${job}`}
            items={[
              { label: "Open", to: `/materials/${d.id}` },
              { label: "Rename", onSelect: () => onRename(d) },
            ]}
          />
        </div>
      </td>
    </tr>
  );
}
