// SPDX-License-Identifier: Apache-2.0
import { Link, useNavigate } from "react-router-dom";
import { DocIcon, PlusIcon } from "../../components/icons";
import { Button, FullPageLoader, Notice } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { exportUrl, useDocuments, useMaterialsMutations } from "../../lib/materials";

export function MaterialsPage() {
  const docs = useDocuments();
  const m = useMaterialsMutations();
  const navigate = useNavigate();

  const items = docs.data ?? [];
  const readyCount = items.filter((d) => !d.flagged).length;
  const hasMaster = items.some((d) => d.is_master);

  const subtitle = items.length
    ? `${items.length} document${items.length === 1 ? "" : "s"}, ${readyCount} ready to send.`
    : "Resumes and cover letters built only from your verified vault facts.";

  return (
    <div className="page page-wide">
      <header className="page-head-row" style={{ marginBottom: 22 }}>
        <div>
          <h1>Materials</h1>
          <p className="muted">{subtitle}</p>
        </div>
        <div className="row">
          <Button
            variant="secondary"
            busy={m.generate.isPending}
            onClick={async () => {
              try {
                const doc = await m.generate.mutateAsync({ kind: "resume", method: "rules" });
                navigate(`/materials/${doc.id}`);
              } catch {
                // shown below
              }
            }}
          >
            Build master resume
          </Button>
          <Link className="btn btn-primary" to="/jobs/matches">
            <PlusIcon />
            Write for a job
          </Link>
        </div>
      </header>

      {m.generate.error ? <Notice>{errorMessage(m.generate.error)}</Notice> : null}
      {docs.isPending ? <FullPageLoader /> : null}
      {docs.isError ? <Notice>{errorMessage(docs.error)}</Notice> : null}

      {docs.data && items.length === 0 ? (
        <div className="empty">
          <p>No documents yet. Start with a master resume: everything verified in your vault, ready to export.</p>
        </div>
      ) : null}

      {items.length > 0 ? (
        <div className="table-wrap">
          <table className="data-table">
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
                <tr key={d.id}>
                  <td>
                    <div className="row" style={{ gap: 12 }}>
                      <span className="doc-thumb" aria-hidden="true">
                        <DocIcon />
                      </span>
                      <Link to={`/materials/${d.id}`} className="row-title">
                        {d.kind === "resume" ? "Resume" : "Cover letter"}
                      </Link>
                    </div>
                  </td>
                  <td>
                    <Link to={`/materials/${d.id}`} className="row-title">
                      {d.target_title || d.title}
                    </Link>
                    {d.target_company ? <div className="muted small">{d.target_company}</div> : null}
                  </td>
                  <td>
                    {d.flagged ? (
                      <span className="badge badge-warn">{d.flagged} to review</span>
                    ) : (
                      <span className="badge badge-ok">Every line backed</span>
                    )}
                    {d.stale ? <span className="badge" style={{ marginLeft: 6 }}>Vault changed</span> : null}
                  </td>
                  <td className="muted small">{new Date(d.created_at).toLocaleDateString()}</td>
                  <td className="cell-action">
                    <div className="row" style={{ justifyContent: "flex-end", gap: 6, flexWrap: "nowrap" }}>
                      <Link className="btn btn-secondary btn-sm" to={`/materials/${d.id}`}>
                        Open
                      </Link>
                      {!d.flagged ? (
                        <a className="btn btn-secondary btn-sm" href={exportUrl(d.id, "pdf")}>
                          Download PDF
                        </a>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {docs.data && !hasMaster ? (
        <div className="panel-box" style={{ maxWidth: 560, marginTop: 24 }}>
          <div className="row-title">You don&apos;t have a master resume yet</div>
          <p className="muted small" style={{ marginTop: 4 }}>
            It holds everything verified in your vault. Each job&apos;s version can then be compared against it.
          </p>
        </div>
      ) : null}
    </div>
  );
}
