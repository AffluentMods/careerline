// SPDX-License-Identifier: Apache-2.0
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { OPEN_STAGES, sentenceCase, STAGE_LABEL, useApplications, type ApplicationSummary } from "../lib/tracker";
import { LoadError, Placeholder } from "./Load";
import { SlideDrawer } from "./ui";

/** Picks the job that something gets written for. Jobs in the tracker come first, matches are a link away. */
export function PickJob({
  open,
  title,
  about,
  actions,
  error,
  onClose,
}: {
  open: boolean;
  title: string;
  /** What will be made, and from what. */
  about: string;
  actions: (app: ApplicationSummary) => ReactNode;
  error?: ReactNode;
  onClose: () => void;
}) {
  return (
    <SlideDrawer open={open} title={title} subtitle={about} onClose={onClose}>
      {error}
      <Jobs actions={actions} />
      <p className="muted">
        Not in your tracker yet? <Link to="/jobs/matches">Open the job in Matches</Link> and use the buttons under it.
      </p>
    </SlideDrawer>
  );
}

function Jobs({ actions }: { actions: (app: ApplicationSummary) => ReactNode }) {
  const apps = useApplications();
  if (apps.isPending) return <Placeholder label="Loading your jobs" />;
  if (!apps.data) return <LoadError error={apps.error} onRetry={apps.refetch} />;
  const rows = apps.data
    .filter((a) => OPEN_STAGES.includes(a.stage))
    .sort((a, b) => b.stage_changed_at.localeCompare(a.stage_changed_at));
  if (!rows.length) return <p className="muted">You aren&apos;t tracking any open jobs yet.</p>;
  return (
    <ul className="rows pick-job">
      {rows.map((a) => (
        <li key={a.id}>
          <div className="grow">
            <div className="row-title">{a.title}</div>
            <div className="muted small">
              {[a.company, sentenceCase(STAGE_LABEL[a.stage])].filter(Boolean).join(", ")}
            </div>
          </div>
          <div className="row">{actions(a)}</div>
        </li>
      ))}
    </ul>
  );
}
