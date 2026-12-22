// SPDX-License-Identifier: Apache-2.0
/**
 * Keeps typed text from being thrown away by accident. A form says when it has unsaved changes;
 * closing its panel, opening another page or closing the tab asks first.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useSyncExternalStore } from "react";

/** The panel a form sits in, so closing a panel only asks about its own form. */
export const UnsavedScope = createContext<string>("page");

interface Entry {
  scope: string;
  discard?: () => void;
}

const entries = new Map<symbol, Entry>();

export function hasUnsaved(scope?: string): boolean {
  for (const e of entries.values()) if (scope === undefined || e.scope === scope) return true;
  return false;
}

function discardAll(scope?: string) {
  for (const [id, e] of [...entries]) {
    if (scope !== undefined && e.scope !== scope) continue;
    entries.delete(id);
    e.discard?.();
  }
}

function warnBeforeClosing(e: BeforeUnloadEvent) {
  if (!entries.size) return;
  e.preventDefault();
  // Older browsers need this to show their question.
  e.returnValue = "";
}

/**
 * Says that this form has unsaved changes. `release` takes that back right away, for the moment
 * between "saved" and the page changing.
 */
export function useUnsaved(dirty: boolean, onDiscard?: () => void): { release: () => void } {
  const scope = useContext(UnsavedScope);
  const id = useRef<symbol | null>(null);
  const discard = useRef(onDiscard);
  useEffect(() => {
    discard.current = onDiscard;
  });
  useEffect(() => {
    if (!dirty) return;
    const mine = Symbol("unsaved");
    id.current = mine;
    entries.set(mine, { scope, discard: () => discard.current?.() });
    window.addEventListener("beforeunload", warnBeforeClosing);
    return () => {
      entries.delete(mine);
      if (!entries.size) window.removeEventListener("beforeunload", warnBeforeClosing);
    };
  }, [dirty, scope]);
  const release = useCallback(() => {
    if (id.current) entries.delete(id.current);
  }, []);
  return { release };
}

// --- The question ---------------------------------------------------------------------

interface Question {
  answer: (leave: boolean) => void;
}

let question: Question | null = null;
let hosts = 0;
const listeners = new Set<() => void>();

function setQuestion(next: Question | null) {
  question = next;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Used by the one dialog that shows the question. */
export function useQuestion(): Question | null {
  useEffect(() => {
    hosts += 1;
    return () => {
      hosts -= 1;
    };
  }, []);
  return useSyncExternalStore(subscribe, () => question);
}

function ask(): Promise<boolean> {
  if (!hosts) return Promise.resolve(window.confirm("Leave without saving? Your changes will be lost."));
  question?.answer(false);
  return new Promise((resolve) => {
    setQuestion({
      answer: (leave) => {
        setQuestion(null);
        resolve(leave);
      },
    });
  });
}

/** Run `go` right away when nothing is unsaved. Otherwise ask, and only go when the user says so. */
export function leaveSafely(go: () => void, scope?: string, stay?: () => void): void {
  if (!hasUnsaved(scope)) {
    go();
    return;
  }
  void ask().then((leave) => {
    if (!leave) {
      stay?.();
      return;
    }
    discardAll(scope);
    go();
  });
}

/** For a form's own Cancel button: asks when this form (or its panel) has unsaved changes. */
export function useLeave(): (go: () => void) => void {
  const scope = useContext(UnsavedScope);
  return useCallback((go: () => void) => leaveSafely(go, scope), [scope]);
}
