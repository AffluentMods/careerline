// SPDX-License-Identifier: Apache-2.0
import { Link, useLocation, useParams } from "react-router-dom";
import { ExternalIcon } from "../../components/icons";
import { LoadError, StaleNotice } from "../../components/Load";
import { ReadyRows } from "../../components/ReadyRows";
import { FullPageLoader } from "../../components/ui";
import { signed, usePosting, type PostingDetail, type ScoreDetail } from "../../lib/discovery";
import { webHref } from "../../lib/links";
import { formatAgo, sentenceCase } from "../../lib/tracker";
import {
  FilteredNote,
  FreshnessNote,
  PostingActions,
  postingByline,
  PostingChanges,
  PostingFacts,
  PostingLabels,
  ScoreBadge,
  WhyItFits,
} from "./posting-parts";

/** The list the user came from, with its search and its place. */
export interface PostingFrom {
  from: string;
  label: string;
}

export function PostingPage() {
  const { id = "" } = useParams();
  const came = useLocation().state as PostingFrom | null;
  const posting = usePosting(id);
  if (posting.isPending) return <FullPageLoader />;
  return (
    <div className="page">
      <Link to={came?.from ?? "/jobs/matches"} className="back-link">
        Back to {came?.label ?? "matches"}
      </Link>
      <StaleNotice query={posting} />
      {posting.data ? (
        <PostingView p={posting.data} />
      ) : (
        <LoadError error={posting.error} onRetry={posting.refetch} />
      )}
    </div>
  );
}

function PostingView({ p }: { p: PostingDetail }) {
  const sd = p.score_detail;
  return (
    <>
      <header className="page-head ruled posting-head">
        <ScoreBadge posting={p} />
        <div className="grow stack-sm">
          <div>
            <h1>{p.title}</h1>
            <p className="muted">{postingByline(p)}</p>
          </div>
          <PostingLabels labels={p.labels} />
          <FreshnessNote posting={p} />
        </div>
        <div className="posting-do">
          <PostingActions posting={p} />
          {p.url ? (
            <a className="btn btn-ghost" href={webHref(p.url)} target="_blank" rel="noopener noreferrer">
              <ExternalIcon />
              Open original
            </a>
          ) : null}
        </div>
      </header>

      <div className="with-side">
        <div>
          <div className="stack">
            <FilteredNote posting={p} />
            <PostingFacts posting={p} />
            <PostingChanges posting={p} />
          </div>
          <section className="sec stack-sm">
            <h2>Description</h2>
            <pre className="plain-text prose">{p.description || "No description was provided."}</pre>
          </section>
          <section className="sec stack-sm">
            <h2>{sd ? `Why ${sd.score}` : "Fit"}</h2>
            <WhyItFits posting={p} />
            {sd ? <ScoreBreakdown sd={sd} /> : null}
          </section>
          {p.sightings.length ? (
            <section className="sec">
              <h2>Seen on</h2>
              <ul className="rows tight">
                {p.sightings.map((s, i) => (
                  <li key={i}>
                    <span className="grow">
                      {s.url ? (
                        <a href={webHref(s.url)} target="_blank" rel="noopener noreferrer">
                          {s.source_label || "Link"}
                        </a>
                      ) : (
                        s.source_label
                      )}
                    </span>
                    <span className="muted">{sentenceCase(formatAgo(s.seen_at))}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
        <aside className="panel" aria-label="Get ready to apply">
          <h2>Get ready to apply</h2>
          <ul className="rows">
            <ReadyRows postingId={p.id} marks />
          </ul>
          <p className="muted small">Written only from your verified vault facts.</p>
        </aside>
      </div>
    </>
  );
}

/** Fit score plus each adjustment (employer type, contract, years asked...) = the score. */
function ScoreBreakdown({ sd }: { sd: ScoreDetail }) {
  if (!sd.adjustments?.length) return null;
  const sum = sd.base_score + sd.adjustments.reduce((n, a) => n + a.points, 0);
  return (
    <div className="stack-sm score-sum">
      <h3>How the score adds up</h3>
      <table className="data-table">
        <tbody>
          <tr>
            <th scope="row">Fit with your verified vault</th>
            <td className="num-col">{sd.base_score}</td>
          </tr>
          {sd.adjustments.map((a) => (
            <tr key={a.key}>
              <th scope="row">{sentenceCase(a.label)}</th>
              <td className={`num-col ${a.points > 0 ? "text-ok" : "text-danger"}`}>{signed(a.points)}</td>
            </tr>
          ))}
          <tr className="score-total">
            <th scope="row">Score{sum !== sd.score ? " (kept between 0 and 100)" : ""}</th>
            <td className="num-col">{sd.score}</td>
          </tr>
        </tbody>
      </table>
      <p className="small">
        <Link to="/jobs/employers">Change how employer type and job details count</Link>
      </p>
    </div>
  );
}
