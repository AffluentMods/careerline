// SPDX-License-Identifier: Apache-2.0
/** Pieces of a posting that the Jobs list, its details and the full page share. */
import { useNavigate } from "react-router-dom";
import { useToast } from "../../components/Toast";
import { Button, FitBadge, Notice, ProofRow } from "../../components/ui";
import { useAiMutations, useAiSettings } from "../../lib/ai";
import { errorMessage } from "../../lib/api";
import {
  CLEARANCE_LABEL,
  MODE_LABEL,
  SHIFT_OPTIONS,
  signed,
  useDiscoveryMutations,
  type Posting,
  type PostingDetail,
} from "../../lib/discovery";
import { formatAgo, formatDate, formatPay, localDate } from "../../lib/tracker";

const TARGET_LABEL = { above: "Above your target", within: "Around your target", below: "Below your target" };

/** "Riverton, WA, hybrid", without saying "Remote" twice. */
export function postingWhere(p: Pick<Posting, "location" | "work_mode">): string {
  const mode = p.work_mode ? (MODE_LABEL[p.work_mode] ?? "") : "";
  const place = p.location.trim();
  if (!place || !mode) return place || mode;
  return place.toLowerCase().includes(mode.toLowerCase()) ? place : `${place}, ${mode.toLowerCase()}`;
}

/** The facts worth seeing before reading the posting. Only what's known. */
export function postingFacts(p: Posting): [name: string, value: string][] {
  const facts: [string, string][] = [["Pay", formatPay(p) || "No pay posted"]];
  if (p.filter.pay_vs_target) facts.push(["Against your target", TARGET_LABEL[p.filter.pay_vs_target]]);
  const miles = p.filter.distance_miles;
  facts.push([
    "Where",
    (postingWhere(p) || "Not stated") + (miles === null ? "" : `, ${Math.round(miles)} miles from home`),
  ]);
  if (p.shifts.length) {
    const names = SHIFT_OPTIONS.filter((s) => p.shifts.includes(s.value)).map((s) => s.label);
    facts.push([names.length === 1 ? "Shift" : "Shifts", names.join(", ")]);
  }
  if (p.clearance) facts.push(["Clearance", CLEARANCE_LABEL[p.clearance] ?? p.clearance]);
  if (p.closes_on) facts.push(["Closes", formatDate(p.closes_on)]);
  return facts;
}

export function PostingFacts({ posting }: { posting: Posting }) {
  return (
    <dl className="facts">
      {postingFacts(posting).map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** "Northgate Shipping Co., posted yesterday" */
export function postingByline(p: Posting): string {
  return [p.company, p.posted_at ? `posted ${formatAgo(p.posted_at)}` : ""].filter(Boolean).join(", ");
}

/** "Keyword fit 72, +10 public employer, -3 stretch" */
export function scoreSummary(score: NonNullable<Posting["score"]>): string {
  const parts = [`${score.method === "ai" ? "AI" : "Keyword"} fit ${score.base ?? score.score}`];
  for (const a of score.adjustments ?? []) parts.push(`${signed(a.points)} ${a.label}`);
  return `${parts.join(", ")}${score.stale ? " (your vault changed since)" : ""}`;
}

export function ScoreBadge({ score }: { score: Posting["score"] }) {
  return <FitBadge score={score?.score} title={score ? scoreSummary(score) : undefined} />;
}

/** What the last freshness check found, for jobs that are closed or couldn't be checked. */
export function FreshnessNote({ posting: p }: { posting: Posting }) {
  if (p.freshness === "closed") {
    return (
      <p className="small text-danger">
        Looks closed{p.closed_at ? ` (checked ${formatDate(localDate(p.closed_at))})` : ""}. {p.closed_reason}
      </p>
    );
  }
  if (p.freshness === "unverified") {
    return (
      <p className="muted small">
        Not checked: this site doesn&apos;t allow automated checks. Last seen by a source or alert email{" "}
        {formatDate(localDate(p.last_seen_at))}.
      </p>
    );
  }
  return null;
}

/** What was found about the posting: employer type, contract, years asked... */
export function PostingLabels({ labels }: { labels: Posting["labels"] | undefined }) {
  if (!labels?.length) return null;
  return (
    <ul className="chips" aria-label="About this job">
      {labels.map((l) => (
        <li
          key={l.key}
          className={`badge${l.tone === "good" ? " badge-ok" : l.tone === "warn" ? " badge-warn" : ""}`}
          title={l.why || undefined}
        >
          {l.text}
        </li>
      ))}
    </ul>
  );
}

export function FilteredNote({ posting: p }: { posting: Posting }) {
  if (p.filter.passed) return null;
  return (
    <Notice tone="info">
      <strong>Filtered out:</strong> {p.filter.reasons.join(" ")}
    </Notice>
  );
}

/** Save, dismiss and track, each with a way back. */
export function usePostingActions() {
  const m = useDiscoveryMutations();
  const toast = useToast();
  const navigate = useNavigate();

  function toggle(p: Posting, to: "saved" | "dismissed") {
    if (p.status === "tracked") return;
    const before = p.status;
    const next = before === to ? "new" : to;
    m.setStatus.mutate({ id: p.id, status: next });
    const text =
      to === "saved"
        ? next === "saved"
          ? `Saved "${p.title}"`
          : `Removed "${p.title}" from Saved`
        : next === "dismissed"
          ? `Dismissed "${p.title}"`
          : `Restored "${p.title}"`;
    toast.push(text, { label: "Undo", onClick: () => m.setStatus.mutate({ id: p.id, status: before }) });
  }

  return {
    m,
    toggleSaved: (p: Posting) => toggle(p, "saved"),
    toggleDismissed: (p: Posting) => toggle(p, "dismissed"),
    track: async (p: Posting) => {
      try {
        const tracked = await m.track.mutateAsync(p.id);
        toast.push(`Added "${p.title}" to Tracker`);
        if (tracked.application_id) navigate(`/tracker/applications/${tracked.application_id}`);
      } catch (err) {
        toast.push(errorMessage(err));
      }
    },
  };
}

/** "Track this job", or the way to it once it's tracked. */
export function TrackButton({ posting: p }: { posting: Posting }) {
  const { m, track } = usePostingActions();
  const navigate = useNavigate();
  return p.application_id ? (
    <Button onClick={() => navigate(`/tracker/applications/${p.application_id}`)}>Open in Tracker</Button>
  ) : (
    <Button busy={m.track.isPending} onClick={() => void track(p)}>
      Track this job
    </Button>
  );
}

export function SaveButton({ posting: p }: { posting: Posting }) {
  const { toggleSaved } = usePostingActions();
  if (p.status === "tracked") return null;
  return (
    <Button variant="secondary" onClick={() => toggleSaved(p)}>
      {p.status === "saved" ? "Unsave" : "Save"}
    </Button>
  );
}

export function DismissButton({ posting: p }: { posting: Posting }) {
  const { toggleDismissed } = usePostingActions();
  if (p.status === "tracked") return null;
  return (
    <Button variant="ghost" onClick={() => toggleDismissed(p)}>
      {p.status === "dismissed" ? "Restore" : "Dismiss"}
    </Button>
  );
}

/** Each requirement beside the vault facts behind it, then what's missing. */
export function WhyItFits({ posting: p }: { posting: PostingDetail }) {
  const ai = useAiMutations();
  const settings = useAiSettings();
  const aiOn = Boolean(settings.data && settings.data.provider !== "none");
  const sd = p.score_detail;
  const found = sd ? sd.matched.length + sd.gaps.length : 0;
  const scoring = (method: "rules" | "ai") => ai.score.isPending && ai.score.variables?.method === method;

  return (
    <div className="stack">
      {!sd ? <p className="muted">Not scored yet. Scores use only your verified vault facts.</p> : null}
      {sd?.stale ? <Notice tone="info">Your vault changed since this was scored. It will be rescored shortly.</Notice> : null}
      {found === 1 ? (
        <p className="muted">Only 1 requirement was found in this posting, so read it yourself too.</p>
      ) : sd?.summary ? (
        <p className="muted prose">{sd.summary}</p>
      ) : null}
      {found ? (
        <div>
          <div className="proof-head" aria-hidden="true">
            <span>They ask for</span>
            <span />
            <span>Your proof</span>
          </div>
          <ul>
            {sd!.matched.map((item, i) => (
              <ProofRow key={i} claim={item.requirement} proof={item.evidence.join("; ") || "Found in your verified vault"} />
            ))}
            {sd!.gaps.map((gap, i) => (
              <ProofRow key={`gap-${i}`} claim={gap} proof={null} />
            ))}
          </ul>
        </div>
      ) : null}
      {sd?.red_flags.length ? (
        <div>
          <h3>Watch out for</h3>
          <ul className="bullets">
            {sd.red_flags.map((flag, i) => (
              <li key={i}>{flag}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="row score-actions">
        <Button
          variant="ghost"
          size="sm"
          busy={scoring("rules")}
          onClick={() => ai.score.mutate({ postingId: p.id, method: "rules" })}
        >
          {sd ? "Score again" : "Score it"}
        </Button>
        {aiOn ? (
          <Button
            variant="ghost"
            size="sm"
            busy={scoring("ai")}
            onClick={() => ai.score.mutate({ postingId: p.id, method: "ai" })}
          >
            {sd?.method === "ai" ? "Score again with AI" : "Score with AI"}
          </Button>
        ) : null}
      </div>
      {ai.score.error ? <Notice>{errorMessage(ai.score.error)}</Notice> : null}
    </div>
  );
}
