// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { DraftNotice } from "../../components/FormExtras";
import { DocIcon, PlusIcon } from "../../components/icons";
import { Menu } from "../../components/Menu";
import { Button, Field, Notice, SelectField, TextAreaField } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { useDraft } from "../../lib/drafts";
import {
  downloadUrl,
  formatBytes,
  formatDate,
  localDate,
  sentenceCase,
  trackerKeys,
  useTrackerMutations,
  type ApplicationDetail,
  type Attachment,
  type EventData,
  type EventKind,
  type TimelineEvent,
} from "../../lib/tracker";
import { useUndo } from "../../lib/undo";
import { useLeave } from "../../lib/unsaved";

export type EntryKind = Exclude<EventKind, "stage_change">;

const KINDS: { value: EntryKind; label: string }[] = [
  { value: "note", label: "Note" },
  { value: "interview", label: "Interview" },
  { value: "contact", label: "Call or message" },
  { value: "sent", label: "Something you sent" },
  { value: "other", label: "Other" },
];
const FORMATS = { phone: "Phone", video: "Video", onsite: "On-site", other: "Other" };
const CHANNELS = { email: "Email", phone: "Phone", message: "Message", in_person: "In person", other: "Other" };
const FILE_TYPES = ".pdf,.docx,.png,.jpg,.jpeg,.txt";

const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));

/** "Video interview with the analytics manager", "Resume v3 and cover letter". */
export function eventSummary(e: Pick<TimelineEvent, "data">): string {
  const d = e.data;
  const format = d.interview_format && d.interview_format !== "other" ? FORMATS[d.interview_format] : "";
  const parts = [
    d.interview_format ? (format ? `${format} interview` : "Interview") : "",
    d.channel && d.channel !== "other" ? CHANNELS[d.channel] : "",
    d.with_whom ? `with ${d.with_whom}` : "",
  ];
  return [sentenceCase(parts.filter(Boolean).join(" ")), d.materials].filter(Boolean).join(", ");
}

/** One file. Removing it can be undone for a few seconds. */
export function FileRow({ file }: { file: Attachment }) {
  const undo = useUndo();
  if (undo.isGone(file.id)) return null;
  const remove = () =>
    undo.remove({
      id: file.id,
      text: `Removed ${file.filename}`,
      path: `/tracker/attachments/${file.id}`,
      refresh: [trackerKeys.all],
    });
  return (
    <li>
      <DocIcon />
      <div className="grow">
        <a href={downloadUrl(file.id)} download>
          {file.filename}
        </a>{" "}
        <span className="muted small">{formatBytes(file.size_bytes)}</span>{" "}
        {file.sent_copy ? (
          <span className="badge badge-info" title="Kept exactly as it was when you applied">
            What you sent
          </span>
        ) : null}
      </div>
      <Button variant="ghost" size="sm" aria-label={`Remove ${file.filename}`} onClick={remove}>
        Remove
      </Button>
    </li>
  );
}

function nowLocalInput(): string {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

/** Only what belongs to this kind of entry. Switching kinds keeps the rest in the form. */
function dataFor(kind: EntryKind, d: EventData): EventData {
  if (kind === "sent") return d.materials ? { materials: d.materials } : {};
  const out: EventData = {};
  if (kind === "interview" && d.interview_format) out.interview_format = d.interview_format;
  if (kind === "contact" && d.channel) out.channel = d.channel;
  if ((kind === "interview" || kind === "contact") && d.with_whom) out.with_whom = d.with_whom;
  return out;
}

function EntryForm({ applicationId, start, onDone }: { applicationId: string; start: EntryKind; onDone: () => void }) {
  const m = useTrackerMutations();
  const leave = useLeave();
  const [kind, setKind] = useState<EntryKind>(start);
  // The Note and Interview buttons also work while the form is open: the text stays.
  const [started, setStarted] = useState(start);
  if (started !== start) {
    setStarted(start);
    setKind(start);
  }
  const [initial] = useState(() => ({ title: "", body: "", when: nowLocalInput(), data: {} as EventData }));
  const draft = useDraft(`entry-${applicationId}`, initial);
  const { title, body, when, data } = draft.value;
  const set = (change: Partial<typeof draft.value>) => draft.set((now) => ({ ...now, ...change }));
  const setData = (next: EventData) => set({ data: next });
  const [file, setFile] = useState<File | null>(null);
  /** The entry, once it's saved. When only the file failed, trying again sends only the file. */
  const [savedId, setSavedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    let eventId = savedId;
    try {
      if (!eventId) {
        const event = await m.addEvent.mutateAsync({
          applicationId,
          body: {
            kind,
            title: title.trim(),
            body: body.trim(),
            occurred_at: new Date(when).toISOString(),
            data: dataFor(kind, data),
          },
        });
        eventId = event.id;
        draft.done();
      }
      if (file) await m.upload.mutateAsync({ applicationId, file, eventId });
      onDone();
    } catch (err) {
      setSavedId(eventId);
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  if (savedId) {
    return (
      <form className="panel stack entry-form-panel" aria-label="Add the file" onSubmit={submit}>
        <p>The entry is in your timeline, but the file isn&apos;t yet.</p>
        {error ? <Notice>{error}</Notice> : null}
        <Field
          label="File"
          type="file"
          accept={FILE_TYPES}
          hint={file ? `${file.name} is picked. Choose another to replace it.` : "PDF, Word, PNG, JPEG or text, up to 10 MB."}
          onChange={(e) => setFile(e.target.files?.[0] ?? file)}
        />
        <div className="row">
          <Button type="submit" busy={busy} disabled={!file}>
            Try the file again
          </Button>
          <Button type="button" variant="ghost" onClick={onDone}>
            Leave the file out
          </Button>
        </div>
      </form>
    );
  }

  return (
    <form className="panel stack entry-form-panel" aria-label="Add to timeline" onSubmit={submit}>
      <DraftNotice draft={draft} />
      <div className="form-grid">
        <SelectField
          label="What happened"
          value={kind}
          options={KINDS}
          onChange={(e) => setKind(e.target.value as EntryKind)}
        />
        <Field label="When" type="datetime-local" value={when} required onChange={(e) => set({ when: e.target.value })} />
        {kind === "sent" ? (
          <div className="span-2">
            <Field
              label="What you sent"
              maxLength={200}
              placeholder="Resume, cover letter, portfolio"
              value={data.materials ?? ""}
              onChange={(e) => setData({ ...data, materials: e.target.value })}
            />
          </div>
        ) : null}
        {kind === "interview" ? (
          <SelectField
            label="Format"
            value={data.interview_format ?? ""}
            placeholder="Not set"
            options={options(FORMATS)}
            onChange={(e) =>
              setData({ ...data, interview_format: (e.target.value || undefined) as EventData["interview_format"] })
            }
          />
        ) : null}
        {kind === "contact" ? (
          <SelectField
            label="How"
            value={data.channel ?? ""}
            placeholder="Not set"
            options={options(CHANNELS)}
            onChange={(e) => setData({ ...data, channel: (e.target.value || undefined) as EventData["channel"] })}
          />
        ) : null}
        {kind === "interview" || kind === "contact" ? (
          <Field
            label="With (optional)"
            maxLength={200}
            value={data.with_whom ?? ""}
            onChange={(e) => setData({ ...data, with_whom: e.target.value })}
          />
        ) : null}
      </div>
      <TextAreaField
        label={kind === "note" ? "Note" : "Details (optional)"}
        rows={4}
        maxLength={10_000}
        autoFocus={kind === "note"}
        required={kind === "note" && !title.trim() && !file}
        value={body}
        onChange={(e) => set({ body: e.target.value })}
      />
      <div className="form-grid">
        <Field label="Title (optional)" maxLength={200} value={title} onChange={(e) => set({ title: e.target.value })} />
        <Field
          label="Attach a file (optional)"
          type="file"
          accept={FILE_TYPES}
          hint="PDF, Word, PNG, JPEG or text, up to 10 MB. Stored encrypted."
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
      </div>
      {error ? <Notice>{error}</Notice> : null}
      <div className="row">
        <Button type="submit" busy={busy}>
          Add to timeline
        </Button>
        <Button type="button" variant="ghost" onClick={() => leave(onDone)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

const KIND_NAME: Record<EventKind, string> = {
  stage_change: "stage change",
  note: "note",
  sent: "sent",
  interview: "interview",
  contact: "call or message",
  other: "entry",
};

/** Everything that happened, newest first, with small buttons to add to it. */
export function Timeline({
  detail,
  adding,
  onAdding,
}: {
  detail: ApplicationDetail;
  adding: EntryKind | null;
  onAdding: (kind: EntryKind | null) => void;
}) {
  const m = useTrackerMutations();
  const undo = useUndo();
  const app = detail.application;
  const error = m.upload.error;
  const events = detail.events.filter((e) => !undo.isGone(e.id));
  return (
    <section aria-label="Timeline">
      <div className="row-between timeline-head">
        <h2>Timeline</h2>
        <div className="row">
          <Button variant="secondary" size="sm" aria-label="Add a note" onClick={() => onAdding("note")}>
            <PlusIcon />
            Note
          </Button>
          <Button variant="secondary" size="sm" aria-label="Add an interview" onClick={() => onAdding("interview")}>
            <PlusIcon />
            Interview
          </Button>
          <label className="btn btn-secondary btn-sm file-btn" aria-busy={m.upload.isPending || undefined}>
            <PlusIcon />
            {m.upload.isPending ? "Uploading..." : "File"}
            <input
              type="file"
              className="sr-only"
              aria-label="Add a file"
              accept={FILE_TYPES}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) m.upload.mutate({ applicationId: app.id, file });
              }}
            />
          </label>
        </div>
      </div>
      {error ? <Notice>{errorMessage(error)}</Notice> : null}
      {adding ? (
        <EntryForm applicationId={app.id} start={adding} onDone={() => onAdding(null)} />
      ) : null}
      <ol className="rows top timeline-rows">
        {events.map((e) => {
          const day = localDate(e.occurred_at);
          const summary = eventSummary(e);
          const heading = e.title || summary;
          return (
            <li key={e.id}>
              <time className="muted num" dateTime={e.occurred_at}>
                {formatDate(day)}
              </time>
              {e.kind === "stage_change" ? (
                <div className="grow muted">{e.title}</div>
              ) : (
                <>
                  <div className="grow">
                    {heading ? <div className="row-title">{heading}</div> : null}
                    {e.title && summary ? <div className="muted small">{summary}</div> : null}
                    {e.body ? <p className="plain-text">{e.body}</p> : null}
                    {e.attachments.length ? (
                      <ul className="files">
                        {e.attachments.map((f) => (
                          <FileRow key={f.id} file={f} />
                        ))}
                      </ul>
                    ) : null}
                  </div>
                  <Menu
                    label={`Delete ${KIND_NAME[e.kind]} from ${formatDate(day)}`}
                    items={[
                      {
                        label: "Delete",
                        danger: true,
                        onSelect: () =>
                          undo.remove({
                            id: e.id,
                            text: "Deleted from the timeline",
                            path: `/tracker/events/${e.id}`,
                            refresh: [trackerKeys.all],
                          }),
                      },
                    ]}
                  />
                </>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
