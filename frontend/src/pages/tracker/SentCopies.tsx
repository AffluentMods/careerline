// SPDX-License-Identifier: Apache-2.0
import { useState } from "react";
import { Link } from "react-router-dom";
import { Button, Checkbox, Notice, SlideDrawer } from "../../components/ui";
import { ApiError, errorMessage } from "../../lib/api";
import type { DocSummary } from "../../lib/materials";
import { formatAgoTime } from "../../lib/tracker";

const KIND = { resume: "Resume", cover_letter: "Cover letter" };
const MAX = 5;

/** The newest resume and the newest letter: most likely what was sent. */
export function likelySent(docs: DocSummary[]): string[] {
  const newest = (kind: DocSummary["kind"]) =>
    docs
      .filter((d) => d.kind === kind)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, 1)
      .map((d) => d.id);
  return [...newest("resume"), ...newest("cover_letter")];
}

/** Asked when a job moves to Applied: which documents were sent, so a copy of each is kept as it is now. */
export function SentCopies({
  title,
  docs,
  onMove,
  onClose,
}: {
  title: string;
  docs: DocSummary[];
  /** Moves the job, keeping copies of these documents. */
  onMove: (documentIds: string[]) => Promise<void>;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState(() => likelySent(docs));
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<"copies" | "none" | null>(null);
  const unchecked = error instanceof ApiError && error.code === "unverified_content";

  async function go(ids: string[]) {
    setBusy(ids.length ? "copies" : "none");
    setError(null);
    try {
      await onMove(ids);
    } catch (err) {
      setError(err);
      setBusy(null);
    }
  }

  return (
    <SlideDrawer open title="What did you send?" subtitle={title} onClose={onClose}>
      <p>CareerLine keeps a PDF of each one as it is today, so you can look it up before an interview.</p>
      <ul className="rows tight">
        {docs.map((d) => (
          <li key={d.id}>
            <div className="grow">
              <Checkbox
                label={d.title || KIND[d.kind]}
                hint={[KIND[d.kind], d.version_label ? `version ${d.version_label}` : "", `made ${formatAgoTime(d.created_at)}`]
                  .filter(Boolean)
                  .join(", ")}
                checked={picked.includes(d.id)}
                disabled={!picked.includes(d.id) && picked.length >= MAX}
                onChange={(e) =>
                  setPicked((now) => (e.target.checked ? [...now, d.id] : now.filter((id) => id !== d.id)))
                }
              />
            </div>
            <Link className="btn btn-ghost btn-sm" to={`/materials/${d.id}`} aria-label={`Open ${d.title || KIND[d.kind]}`}>
              Open
            </Link>
          </li>
        ))}
      </ul>
      {error ? (
        <Notice>
          {errorMessage(error)}
          {unchecked ? " Open the document to check it, or leave it out here." : ""}
        </Notice>
      ) : null}
      <div className="row drawer-foot">
        <Button busy={busy === "copies"} disabled={!picked.length || busy !== null} onClick={() => void go(picked)}>
          Keep {picked.length === 1 ? "a copy" : "copies"} and move
        </Button>
        <Button variant="ghost" busy={busy === "none"} disabled={busy !== null} onClick={() => void go([])}>
          Move without copies
        </Button>
      </div>
    </SlideDrawer>
  );
}
