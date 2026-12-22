// SPDX-License-Identifier: Apache-2.0
/**
 * Deleting with a way back: the row disappears at once, the request goes out a few seconds later.
 * Undo in between and nothing was ever sent. Closing the page sends what's still waiting.
 */
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import { useToast } from "../components/Toast";
import { api, ApiError, errorMessage } from "./api";

export const UNDO_MS = 6000;

interface Waiting {
  timer: number;
  send: (closing: boolean) => Promise<void>;
}

const waiting = new Map<string, Waiting>();
let hidden: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function setHidden(change: (next: Set<string>) => void) {
  const next = new Set(hidden);
  change(next);
  hidden = next;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Send everything that's still waiting, for example before signing out. */
export async function flushUndo(closing = false): Promise<void> {
  await Promise.all(
    [...waiting.values()].map((w) => {
      window.clearTimeout(w.timer);
      return w.send(closing);
    }),
  );
}

window.addEventListener("pagehide", () => void flushUndo(true));

export interface UndoableDelete {
  /** Id of the row to hide while the request waits. Several when they are deleted together. */
  id: string | string[];
  /** What the message says, for example "Reminder deleted." */
  text: string;
  path: string | string[];
  /** Leave out for a plain DELETE. */
  body?: unknown;
  /** What to load again afterwards. */
  refresh: QueryKey[];
}

export function useUndo() {
  const qc = useQueryClient();
  const toast = useToast();
  const gone = useSyncExternalStore(subscribe, () => hidden);

  const remove = useCallback(
    ({ id: ids, text, path, body, refresh }: UndoableDelete) => {
      const rows = [ids].flat();
      const id = rows.join(" ");
      if (!id || waiting.has(id)) return;
      const show = () => setHidden((s) => rows.forEach((r) => s.delete(r)));
      const send = async (closing: boolean) => {
        waiting.delete(id);
        const paths = [path].flat();
        const problems: unknown[] = [];
        const drop = async (one: string) => {
          try {
            await api(one, { method: body === undefined ? "DELETE" : "PATCH", body, keepalive: closing });
          } catch (err) {
            // Already gone is what was asked for.
            if (!(err instanceof ApiError && err.status === 404)) problems.push(err);
          }
        };
        // A closing page has no time to wait for one answer after another.
        if (closing) await Promise.all(paths.map(drop));
        else for (const one of paths) await drop(one);
        if (problems.length) {
          const what = paths.length > 1 ? `${problems.length} of ${paths.length} weren't deleted.` : "That wasn't deleted.";
          toast.push(`${what} ${errorMessage(problems[0])}`);
        }
        await Promise.all(refresh.map((queryKey) => qc.invalidateQueries({ queryKey })));
        show();
      };
      setHidden((s) => rows.forEach((r) => s.add(r)));
      waiting.set(id, { timer: window.setTimeout(() => void send(false), UNDO_MS), send });
      toast.push(text, {
        label: "Undo",
        onClick: () => {
          const w = waiting.get(id);
          if (!w) return;
          window.clearTimeout(w.timer);
          waiting.delete(id);
          show();
        },
      });
    },
    [qc, toast],
  );

  return { remove, isGone: (id: string) => gone.has(id) };
}
