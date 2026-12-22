// SPDX-License-Identifier: Apache-2.0
import type { ReactNode } from "react";
import { PageHead, SectionTabs } from "../../components/PageHead";

const TABS = [
  { to: "/jobs/sources", label: "Sources" },
  { to: "/jobs/filters", label: "Filters" },
  { to: "/jobs/employers", label: "Employer scoring" },
];

/** The top of the three Search setup pages. Each brings its own sentence and its one main action. */
export function SetupHead({ sub, actions }: { sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="tabbed">
      <PageHead back={{ to: "/jobs/matches", label: "Back to matches" }} title="Search setup" sub={sub} actions={actions} />
      <SectionTabs label="Search setup" tabs={TABS} />
    </div>
  );
}
