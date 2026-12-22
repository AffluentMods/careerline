// SPDX-License-Identifier: Apache-2.0
/** Ticking off, moving and deleting reminders, each with a way back and a word when it fails. */
import { useToast } from "../components/Toast";
import { errorMessage } from "./api";
import { formatDay, trackerKeys, useTrackerMutations } from "./tracker";
import { useUndo } from "./undo";

type Named = { id: string; title: string };

export function useReminderActions() {
  const m = useTrackerMutations();
  const toast = useToast();
  const undo = useUndo();

  async function change(r: Named, body: { done?: boolean; due_on?: string }, text: string, back: typeof body) {
    try {
      await m.updateReminder.mutateAsync({ id: r.id, body });
    } catch (err) {
      toast.push(`"${r.title}" wasn't changed. ${errorMessage(err)}`);
      return;
    }
    toast.push(text, {
      label: "Undo",
      onClick: () =>
        m.updateReminder.mutate(
          { id: r.id, body: back },
          { onError: (err) => toast.push(`That wasn't undone. ${errorMessage(err)}`) },
        ),
    });
  }

  return {
    busy: m.updateReminder.isPending,
    isGone: undo.isGone,
    setDone: (r: Named, done = true) =>
      void change(r, { done }, `"${r.title}" is ${done ? "done" : "open again"}`, { done: !done }),
    moveTo: (r: Named & { due_on: string }, day: string) =>
      void change(r, { due_on: day }, `"${r.title}" moved to ${formatDay(day)}`, { due_on: r.due_on }),
    remove: (r: Named) =>
      undo.remove({
        id: r.id,
        text: `Deleted "${r.title}"`,
        path: `/tracker/reminders/${r.id}`,
        refresh: [trackerKeys.all],
      }),
  };
}
