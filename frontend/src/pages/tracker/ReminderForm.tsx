// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { DraftNotice } from "../../components/FormExtras";
import { Button, Field, Notice, SelectField } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { useDraft } from "../../lib/drafts";
import {
  addDays,
  localToday,
  REMINDER_KINDS,
  useApplications,
  useTrackerMutations,
  type Reminder,
  type ReminderKind,
} from "../../lib/tracker";
import { useLeave } from "../../lib/unsaved";

export type EditableReminder = Pick<Reminder, "id" | "title" | "kind" | "due_on" | "due_time" | "application_id">;

/**
 * Adds a reminder, or changes `reminder`. With `applicationId` it belongs to that application,
 * otherwise you can pick one.
 */
export function ReminderForm({
  applicationId,
  reminder,
  onDone,
}: {
  applicationId?: string;
  reminder?: EditableReminder;
  onDone: () => void;
}) {
  const today = localToday();
  const apps = useApplications();
  const m = useTrackerMutations();
  const leave = useLeave();
  const [initial] = useState(() => ({
    title: reminder?.title ?? "",
    kind: reminder?.kind ?? (applicationId ? ("follow_up" as const) : ("task" as const)),
    due: reminder?.due_on ?? (applicationId ? addDays(today, 7) : today),
    time: reminder?.due_time?.slice(0, 5) ?? "",
    appId: reminder ? (reminder.application_id ?? "") : (applicationId ?? ""),
  }));
  const draft = useDraft<{ title: string; kind: ReminderKind; due: string; time: string; appId: string }>(
    `reminder-${reminder?.id ?? applicationId ?? "new"}`,
    initial,
  );
  const { title, kind, due, time, appId } = draft.value;
  const set = (change: Partial<typeof draft.value>) => draft.set((now) => ({ ...now, ...change }));
  const saving = reminder ? m.updateReminder : m.addReminder;

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      const body = {
        title: title.trim(),
        kind,
        due_on: due,
        due_time: time || null,
        application_id: appId || null,
      };
      if (reminder) await m.updateReminder.mutateAsync({ id: reminder.id, body });
      else await m.addReminder.mutateAsync(body);
      draft.done();
      onDone();
    } catch {
      // shown below
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      <DraftNotice draft={draft} />
      <Field
        label="What to do"
        required
        maxLength={200}
        placeholder="Follow up with the recruiter"
        value={title}
        onChange={(e) => set({ title: e.target.value })}
      />
      <div className="form-grid">
        <Field label="Due date" type="date" required value={due} onChange={(e) => set({ due: e.target.value })} />
        <Field label="Time (optional)" type="time" value={time} onChange={(e) => set({ time: e.target.value })} />
        <SelectField
          label="Type"
          value={kind}
          options={REMINDER_KINDS}
          onChange={(e) => set({ kind: e.target.value as ReminderKind })}
        />
        {applicationId ? null : (
          <SelectField
            label="Application (optional)"
            value={appId}
            placeholder="None"
            options={(apps.data ?? []).map((a) => ({
              value: a.id,
              label: a.company ? `${a.title} (${a.company})` : a.title,
            }))}
            onChange={(e) => set({ appId: e.target.value })}
          />
        )}
      </div>
      {saving.error ? <Notice>{errorMessage(saving.error)}</Notice> : null}
      <div className="row">
        <Button type="submit" busy={saving.isPending}>
          {reminder ? "Save reminder" : "Add reminder"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => leave(onDone)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
