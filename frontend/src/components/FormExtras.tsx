// SPDX-License-Identifier: Apache-2.0
import type { Draft } from "../lib/drafts";
import { Button } from "./ui";

/** Says that the form opened with text from an earlier visit, with a way to start over. */
export function DraftNotice<T>({ draft }: { draft: Draft<T> }) {
  if (!draft.restored) return null;
  return (
    <div className="notice notice-info load-failed" role="status">
      <span className="grow">This is what you typed before. It isn&apos;t saved yet.</span>
      <Button type="button" variant="secondary" size="sm" onClick={draft.reset}>
        Start over
      </Button>
    </div>
  );
}

/** The save button of a long form. Stays in view, and says when something isn't saved yet. */
export function SaveBar({
  dirty,
  busy,
  label,
  saved,
  onSave,
  onDiscard,
  disabled,
}: {
  dirty: boolean;
  busy?: boolean;
  label: string;
  /** Said after saving, for example "Filters saved." */
  saved?: string | null;
  /** Leave out inside a <form>, where the button submits. */
  onSave?: () => void;
  onDiscard?: () => void;
  disabled?: boolean;
}) {
  return (
    <div className={`save-bar${dirty ? " is-dirty" : ""}`}>
      <Button type={onSave ? "button" : "submit"} onClick={onSave} busy={busy} disabled={disabled}>
        {label}
      </Button>
      {dirty && onDiscard ? (
        <Button type="button" variant="ghost" onClick={onDiscard} disabled={busy}>
          Undo changes
        </Button>
      ) : null}
      <span role="status" className="small">
        {dirty ? "Unsaved changes" : (saved ?? "")}
      </span>
    </div>
  );
}
