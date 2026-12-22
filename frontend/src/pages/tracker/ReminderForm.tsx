// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { Button, Field, Notice, SelectField } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import {
  addDays,
  localToday,
  REMINDER_KINDS,
  useApplications,
  useTrackerMutations,
  type ReminderKind,
} from "../../lib/tracker";

/** Adds a reminder. With `applicationId` it belongs to that application, otherwise you can pick one. */
export function ReminderForm({ applicationId, onDone }: { applicationId?: string; onDone: () => void }) {
  const today = localToday();
  const apps = useApplications();
  const m = useTrackerMutations();
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<ReminderKind>(applicationId ? "follow_up" : "task");
  const [due, setDue] = useState(applicationId ? addDays(today, 7) : today);
  const [time, setTime] = useState("");
  const [appId, setAppId] = useState(applicationId ?? "");

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await m.addReminder.mutateAsync({
        title: title.trim(),
        kind,
        due_on: due,
        due_time: time || null,
        application_id: appId || null,
      });
      onDone();
    } catch {
      // shown below
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      <Field
        label="What to do"
        required
        maxLength={200}
        placeholder="Follow up with the recruiter"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <div className="form-grid">
        <Field label="Due date" type="date" required value={due} onChange={(e) => setDue(e.target.value)} />
        <Field label="Time (optional)" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        <SelectField
          label="Type"
          value={kind}
          options={REMINDER_KINDS}
          onChange={(e) => setKind(e.target.value as ReminderKind)}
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
            onChange={(e) => setAppId(e.target.value)}
          />
        )}
      </div>
      {m.addReminder.error ? <Notice>{errorMessage(m.addReminder.error)}</Notice> : null}
      <div className="row">
        <Button type="submit" busy={m.addReminder.isPending}>
          Add reminder
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
