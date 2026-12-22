// SPDX-License-Identifier: Apache-2.0
import { Link, useNavigate, useParams } from "react-router-dom";
import { ExternalIcon } from "../../components/icons";
import { Button, FullPageLoader, Notice } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { useAiMutations, useAiSettings } from "../../lib/ai";
import { MODE_LABEL, signed, useDiscoveryMutations, usePosting, type PostingDetail, type ScoreDetail } from "../../lib/discovery";
import { webHref } from "../../lib/links";
import { formatDate, formatPay } from "../../lib/tracker";
import { FreshnessNote, PostingLabels, ScoreBadge } from "./JobsPage";
import { PostingExtras } from "./PostingExtras";

export function PostingPage() {
  const { id = "" } = useParams();
  const posting = usePosting(id);
  if (posting.isPending) return <FullPageLoader />;
  if (posting.isError) {
    return (
      <div className="page">
        <Notice>{errorMessage(posting.error)}</Notice>
        <Link to="/jobs/matches">Back to matches</Link>
      </div>
    );
  }
  return <PostingView p={posting.data} />;
}

function PostingView({ p }: { p: PostingDetail }) {
  const m = useDiscoveryMutations();
  const ai = useAiMutations();
  const aiSettings = useAiSettings();
  const aiOn = Boolean(aiSettings.data && aiSettings.data.provider !== "none");
  const navigate = useNavigate();
  const sd = p.score_detail;
  const reqCount = sd ? sd.matched.length + sd.gaps.length : 0;

  const payText = formatPay(p) || "No pay posted";
  const targetText =
    p.filter.pay_vs_target === "above"
      ? "Above your target"
      : p.filter.pay_vs_target === "within"
        ? "Around your target"
        : p.filter.pay_vs_target === "below"
          ? "Below your target"
          : "-";
  const modeLabel = p.work_mode ? MODE_LABEL[p.work_mode] : "";
  const whereText =
    p.location && modeLabel && p.location.trim().toLowerCase() === modeLabel.toLowerCase()
      ? p.location.trim()
      : [p.location.trim(), modeLabel].filter(Boolean).join(", ") || "Not stated";

  const scoreActions = (
    <div className="row" style={{ marginTop: 12 }}>
      {aiOn ? (
        <Button
          variant="secondary"
          size="sm"
          busy={ai.score.isPending && ai.score.variables?.method === "ai"}
          onClick={() => ai.score.mutate({ postingId: p.id, method: "ai" })}
        >
          {sd?.method === "ai" ? "Rescore with AI" : "Score with AI"}
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        busy={ai.score.isPending && ai.score.variables?.method === "rules"}
        onClick={() => ai.score.mutate({ postingId: p.id, method: "rules" })}
      >
        Score again
      </Button>
    </div>
  );

  return (
    <div className="page page-wide">
      <div style={{ marginBottom: 8 }}>
        <Link to="/jobs/matches" className="small">
          Back to matches
        </Link>
      </div>

      <header className="page-head-row" style={{ paddingBottom: 20, borderBottom: "1px solid var(--border)" }}>
        <div className="row" style={{ alignItems: "flex-start", gap: 14 }}>
          <ScoreBadge score={p.score} />
          <div>
            <h1>{p.title}</h1>
            <p className="muted small" style={{ marginTop: 2 }}>
              {[p.company, p.posted_at ? `posted ${formatDate(p.posted_at.slice(0, 10))}` : ""].filter(Boolean).join(", ")}
            </p>
            <PostingLabels labels={p.labels} />
            <FreshnessNote posting={p} />
          </div>
        </div>

        <div className="row">
          {p.url ? (
            <a className="btn btn-ghost" href={webHref(p.url)} target="_blank" rel="noopener noreferrer">
              <ExternalIcon />
              Open original
            </a>
          ) : null}
          {p.status !== "tracked" ? (
            <Button
              variant="secondary"
              onClick={() => m.setStatus.mutate({ id: p.id, status: p.status === "saved" ? "new" : "saved" })}
            >
              {p.status === "saved" ? "Unsave" : "Save"}
            </Button>
          ) : null}
          {p.application_id ? (
            <Button onClick={() => navigate(`/tracker/applications/${p.application_id}`)}>Open in tracker</Button>
          ) : (
            <Button
              busy={m.track.isPending}
              onClick={async () => {
                const t = await m.track.mutateAsync(p.id);
                if (t.application_id) navigate(`/tracker/applications/${t.application_id}`);
              }}
            >
              Track this job
            </Button>
          )}
        </div>
      </header>

      {!p.filter.passed ? (
        <div style={{ marginTop: 18 }}>
          <Notice tone="info">
            <strong>Filtered out:</strong> {p.filter.reasons.join(" ")}
          </Notice>
        </div>
      ) : null}

      <div className="today-grid" style={{ marginTop: 24 }}>
        <div className="today-main">
          <div className="jobs-meta-strip" style={{ marginTop: 0, borderTop: "none", paddingTop: 0 }}>
            <div>
              <div className="muted small">Pay</div>
              <div className="meta-val">{payText}</div>
            </div>
            <div>
              <div className="muted small">Against your target</div>
              <div className="meta-val">{targetText}</div>
            </div>
            <div>
              <div className="muted small">Where</div>
              <div className="meta-val">{whereText}</div>
            </div>
          </div>

          <section className="jobs-detail-sec">
            <h2>Description</h2>
            <pre className="plain-text posting-description" style={{ marginTop: 10 }}>
              {p.description || "No description was provided."}
            </pre>
          </section>

          <section className="jobs-detail-sec">
            <h2>{sd ? `Why ${sd.score}` : "Fit"}</h2>
            {sd ? (
              <>
                {sd.stale ? <Notice tone="info">Your vault changed since this was scored. It will be rescored shortly.</Notice> : null}
                {reqCount === 1 ? (
                  <p className="muted small" style={{ marginTop: 6 }}>
                    Only 1 requirement was found in this posting, so read it yourself too.
                  </p>
                ) : null}
                {sd.summary ? <p style={{ marginTop: 8 }}>{sd.summary}</p> : null}
                <ScoreBreakdown sd={sd} />
                {sd.matched.length > 0 ? (
                  <div className="proof-grid" style={{ marginTop: 14 }}>
                    <div className="muted small">They ask for</div>
                    <div />
                    <div className="muted small">Your proof</div>
                    {sd.matched.map((item, i) => (
                      <div key={i} className="proof-row">
                        <div>{item.requirement}</div>
                        <div className="proof-line" aria-hidden="true" />
                        <div>{item.evidence.length ? item.evidence.join("; ") : "Matched in verified vault"}</div>
                      </div>
                    ))}
                  </div>
                ) : null}
                {sd.gaps.length > 0 ? (
                  <div style={{ marginTop: 14 }}>
                    <h3 className="section-title">Gaps</h3>
                    <ul className="reason-list gap">
                      {sd.gaps.map((g, i) => (
                        <li key={i}>{g}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {sd.red_flags.length > 0 ? (
                  <div style={{ marginTop: 14 }}>
                    <h3 className="section-title">Red flags</h3>
                    <ul className="reason-list flag">
                      {sd.red_flags.map((g, i) => (
                        <li key={i}>{g}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {scoreActions}
                {ai.score.error ? <Notice>{errorMessage(ai.score.error)}</Notice> : null}
              </>
            ) : (
              <>
                <p className="muted small" style={{ marginTop: 6 }}>
                  Not scored yet. Scores use only your verified vault facts.
                </p>
                {scoreActions}
                {ai.score.error ? <Notice>{errorMessage(ai.score.error)}</Notice> : null}
              </>
            )}
          </section>

          {p.sightings.length > 0 ? (
            <section className="jobs-detail-sec">
              <h3>Seen on</h3>
              <ul className="rows-list" style={{ marginTop: 8 }}>
                {p.sightings.map((s, i) => (
                  <li key={i} className="row-between">
                    {s.url ? (
                      <a href={webHref(s.url)} target="_blank" rel="noopener noreferrer">
                        {s.source_label || "Link"}
                      </a>
                    ) : (
                      <span>{s.source_label}</span>
                    )}
                    <span className="muted small">{new Date(s.seen_at).toLocaleDateString()}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>

        <aside className="today-rail">
          <div className="panel-box stack">
            <h2>Get ready to apply</h2>
            <PostingExtras posting={p} />
          </div>
        </aside>
      </div>
    </div>
  );
}

/** Fit score plus each adjustment (employer type, contract, years asked...) = the score. */
function ScoreBreakdown({ sd }: { sd: ScoreDetail }) {
  if (!sd.adjustments?.length) return null;
  return (
    <div className="stack-sm" style={{ marginTop: 14 }}>
      <h3 className="section-title">How the score adds up</h3>
      <table className="score-breakdown">
        <tbody>
          <tr>
            <th scope="row">Fit with your verified vault</th>
            <td>{sd.base_score}</td>
          </tr>
          {sd.adjustments.map((a) => (
            <tr key={a.key}>
              <th scope="row">{a.label.charAt(0).toUpperCase() + a.label.slice(1)}</th>
              <td className={a.points > 0 ? "text-ok" : "text-danger"}>{signed(a.points)}</td>
            </tr>
          ))}
          <tr className="score-total">
            <th scope="row">
              Score
              {sd.base_score + sd.adjustments.reduce((n, a) => n + a.points, 0) !== sd.score ? " (kept between 0 and 100)" : ""}
            </th>
            <td>{sd.score}</td>
          </tr>
        </tbody>
      </table>
      <p className="muted small">
        <Link to="/jobs/employers">Change how employer type and job details count</Link>
      </p>
    </div>
  );
}
