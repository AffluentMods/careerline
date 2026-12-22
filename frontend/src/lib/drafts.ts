// SPDX-License-Identifier: Apache-2.0
/**
 * What the user typed but hasn't saved, kept in this browser so a reload, a crash or an ended session
 * doesn't lose it. Cleared on save, on discard and on sign-out. Never used for passwords or keys.
 */
import { useCallback, useEffect, useState } from "react";
import { useUnsaved } from "./unsaved";

const PREFIX = "careerline.draft.";
const OWNER = "careerline.draft-owner";
const MAX_AGE = 30 * 24 * 60 * 60 * 1000;

interface Stored {
  at: number;
  base: unknown;
  value: unknown;
}

function draftKeys(): string[] {
  try {
    return Object.keys(localStorage).filter((k) => k.startsWith(PREFIX));
  } catch {
    return [];
  }
}

export function clearDraft(key: string): void {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    // Storage is turned off, so there is nothing to clear.
  }
}

export function clearAllDrafts(): void {
  for (const k of draftKeys()) clearDraft(k.slice(PREFIX.length));
}

/** Drafts belong to one account. On a shared browser, the next person must not see them. */
export function claimDrafts(userId: string): void {
  try {
    if (localStorage.getItem(OWNER) !== userId) {
      clearAllDrafts();
      localStorage.setItem(OWNER, userId);
    }
  } catch {
    // Storage is turned off, so no drafts are kept at all.
  }
}

function readDraft(key: string): Stored | null {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const stored = JSON.parse(raw) as Stored;
    if (typeof stored.at === "number" && Date.now() - stored.at < MAX_AGE && "value" in stored) return stored;
  } catch {
    // Unreadable: treat it as no draft.
  }
  clearDraft(key);
  return null;
}

function writeDraft(key: string, base: unknown, value: unknown): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify({ at: Date.now(), base, value } satisfies Stored));
  } catch {
    // Full or turned off. The page still warns before leaving.
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Newer data arrived while a form was open. Fields the user changed keep the user's value, every
 * other field takes the newer one, so saving never writes old values back.
 */
export function rebase<T>(base: T, value: T, fresh: T): T {
  if (same(base, value)) return fresh;
  if (!isPlain(base) || !isPlain(value) || !isPlain(fresh)) return value;
  const out: Record<string, unknown> = { ...fresh };
  for (const k of Object.keys(value)) if (!same(base[k], value[k])) out[k] = value[k];
  return out as T;
}

interface FormState<T> {
  /** The saved values the user started from. */
  base: T;
  value: T;
  /** The last starting values the page handed in. */
  seen: string;
  restored: boolean;
}

function start<T>(key: string | null, initial: T): FormState<T> {
  const stored = key ? readDraft(key) : null;
  const value = stored ? rebase(stored.base as T, stored.value as T, initial) : initial;
  return { base: initial, value, seen: JSON.stringify(initial), restored: Boolean(stored) && !same(value, initial) };
}

export interface Draft<T> {
  value: T;
  set: (next: T | ((current: T) => T)) => void;
  dirty: boolean;
  /** True when the form opened with text from an earlier visit. */
  restored: boolean;
  /** The changes were saved. Call it before closing the form or moving on. */
  done: (saved?: T) => void;
  /** The changes are being saved right now, so leaving needs no question. The draft stays until `done`. */
  saving: () => void;
  /** Back to the saved values, and forget the draft. */
  reset: () => void;
}

/** useState for a form, with a draft, a warning before leaving, and newer data merged in. */
export function useDraft<T>(
  key: string | null,
  initial: T,
  /** `ask: false` keeps the text without a question on the way out, for a box that's always there to come back to. */
  options: { ask?: boolean } = {},
): Draft<T> {
  const [state, setState] = useState<FormState<T>>(() => start(key, initial));
  const seen = JSON.stringify(initial);
  let now = state;
  if (seen !== state.seen) {
    now = { ...state, base: initial, value: rebase(state.base, state.value, initial), seen };
    setState(now);
  }
  const { base, value, restored } = now;
  const dirty = !same(base, value);

  const set = useCallback((next: T | ((current: T) => T)) => {
    setState((s) => ({ ...s, value: typeof next === "function" ? (next as (current: T) => T)(s.value) : next }));
  }, []);

  const reset = useCallback(() => {
    if (key) clearDraft(key);
    setState((s) => ({ ...s, value: s.base, restored: false }));
  }, [key]);

  const { release } = useUnsaved(dirty && options.ask !== false, reset);

  const done = useCallback(
    (saved?: T) => {
      if (key) clearDraft(key);
      release();
      setState((s) => ({ ...s, base: saved ?? s.value, restored: false }));
    },
    [key, release],
  );

  useEffect(() => {
    if (!key) return;
    if (dirty) writeDraft(key, base, value);
    else clearDraft(key);
  }, [key, dirty, base, value]);

  return { value, set, dirty, restored: restored && dirty, done, saving: release, reset };
}
