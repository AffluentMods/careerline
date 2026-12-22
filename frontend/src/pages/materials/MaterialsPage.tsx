// SPDX-License-Identifier: Apache-2.0
import { Link, useNavigate } from "react-router-dom";
import { PlusIcon } from "../../components/icons";
import { Menu, type MenuItem } from "../../components/Menu";
import { PageHead } from "../../components/PageHead";
import { Button, FullPageLoader, Notice } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { exportUrl, useDocuments, useMaterialsMutations, type DocSummary } from "../../lib/materials";
import { formatAgo, sentenceCase } from "../../lib/tracker";

/** "2 resumes and 1 cover letter, all ready to send." */
export function materialsSentence(docs: Pick<DocSummary, "kind" | "flagged">[]): string {
  if (!docs.length) return "Resumes and cover letters built only from your verified vault facts.";
  const count = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? "" : "s"}` : "");
  const resumes = docs.filter((d) => d.kind === "resume").length;
  const made = [count(resumes, "resume"), count(docs.length - resumes, "cover letter")].filter(Boolean).join(" and ");
  const flagged = docs.filter((d) => d.flagged).length;
  if (!flagged) return `${made}, ${docs.length > 1 ? "all " : ""}ready to send.`;
  return `${made}. ${flagged} ${flagged === 1 ? "has" : "have"} lines to check before you send ${flagged === 1 ? "it" : "them"}.`;
}

export function MaterialsPage() {
  const docs = useDocuments();
  const m = useMaterialsMutations();
  const navigate = useNavigate();
  const items = docs.data ?? [];
  const hasMaster = items.some((d) => d.is_master);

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
            <Button variant="secondary" busy={m.generate.isPending} onClick={() => void buildMaster()}>
              Build master resume
            </Button>
            <Link className="btn btn-primary" to="/jobs/matches">
              <PlusIcon />
              Write for a job
            </Link>
          </>
        }
      />
      {m.generate.error ? <Notice>{errorMessage(m.generate.error)}</Notice> : null}
      {docs.isPending ? <FullPageLoader /> : null}
      {docs.isError ? <Notice>{errorMessage(docs.error)}</Notice> : null}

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
            <tbody>
              {items.map((d) => (
                <DocumentRow key={d.id} doc={d} />
              ))}
            </tbody>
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
    </div>
  );
}

function DocumentRow({ doc: d }: { doc: DocSummary }) {
  const name = d.is_master ? "Master resume" : d.kind === "resume" ? "Resume" : "Cover letter";
  const job = d.target_title || (d.is_master ? "Any job" : d.title);
  const downloads: MenuItem[] = [
    { label: "Download PDF", href: exportUrl(d.id, "pdf"), download: true },
    { label: "Download Word", href: exportUrl(d.id, "docx"), download: true },
  ];
  return (
    <tr>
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
          <Link to={`/materials/${d.id}`} className="row-title">
            {name}
          </Link>
        </div>
      </td>
      <td>
        {d.posting_id ? <Link to={`/jobs/postings/${d.posting_id}`}>{job}</Link> : job}
        {d.target_company ? <div className="muted small">{d.target_company}</div> : null}
      </td>
      <td>
        {d.flagged ? (
          <span className="badge badge-warn">
            {d.flagged} line{d.flagged === 1 ? "" : "s"} to check
          </span>
        ) : (
          <span className="badge badge-ok">Every line backed</span>
        )}
        {d.stale ? <div className="muted small">Your vault changed since</div> : null}
      </td>
      <td>{sentenceCase(formatAgo(d.created_at))}</td>
      <td className="cell-action">
        {d.flagged ? (
          <Link className="btn btn-secondary btn-sm" to={`/materials/${d.id}`}>
            Check
          </Link>
        ) : (
          <Menu label={`Download ${name.toLowerCase()} for ${job}`} items={downloads} className="btn btn-secondary btn-sm">
            Download
          </Menu>
        )}
      </td>
    </tr>
  );
}
