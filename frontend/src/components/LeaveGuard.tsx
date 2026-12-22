// SPDX-License-Identifier: Apache-2.0
import { useEffect, useId, useRef } from "react";
import { useBlocker } from "react-router-dom";
import { useFocusTrap } from "../lib/focus";
import { hasUnsaved, leaveSafely, useQuestion } from "../lib/unsaved";
import { Button } from "./ui";

/** The "Leave without saving?" question. */
export function LeaveDialog() {
  const question = useQuestion();
  if (!question) return null;
  return <LeaveQuestion onAnswer={question.answer} />;
}

function LeaveQuestion({ onAnswer }: { onAnswer: (leave: boolean) => void }) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onKeyDown = useFocusTrap(panel, () => onAnswer(false));
  return (
    <div
      className="dialog-scrim"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onAnswer(false);
      }}
    >
      <div
        ref={panel}
        className="dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <h2 id={titleId}>Leave without saving?</h2>
        <p className="muted">Something here isn&apos;t saved yet, and it would be lost.</p>
        <div className="row">
          <Button type="button" data-autofocus onClick={() => onAnswer(false)}>
            Keep editing
          </Button>
          <Button type="button" variant="danger" onClick={() => onAnswer(true)}>
            Discard changes
          </Button>
        </div>
      </div>
    </div>
  );
}

const SIGN_IN = /^\/(login|setup|register)(\/|$)/;

/** Asks before a link, a shortcut or the Back button leaves a page with unsaved changes. */
export function LeaveGuard() {
  const blocker = useBlocker(({ currentLocation, nextLocation, historyAction }) => {
    if (!hasUnsaved()) return false;
    // An ended session has to reach the sign-in page. Drafts bring the text back afterwards.
    if (SIGN_IN.test(nextLocation.pathname)) return false;
    if (currentLocation.pathname !== nextLocation.pathname) return true;
    // Panels open and close through the address, so only the Back button counts here.
    return historyAction === "POP" && currentLocation.search !== nextLocation.search;
  });
  const { state } = blocker;
  const latest = useRef(blocker);
  useEffect(() => {
    latest.current = blocker;
  });
  useEffect(() => {
    if (state !== "blocked") return;
    leaveSafely(
      () => latest.current.proceed?.(),
      undefined,
      () => latest.current.reset?.(),
    );
  }, [state]);
  return null;
}
