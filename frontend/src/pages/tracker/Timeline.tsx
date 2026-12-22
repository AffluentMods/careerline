// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { DocIcon, PlusIcon } from "../../components/icons";
import { Menu } from "../../components/Menu";
import { Button, Field, Notice, SelectField, TextAreaField } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import {
  downloadUrl,
  formatBytes,
  formatDate,
  localDate,
  sentenceCase,
  useTrackerMutations,
  type ApplicationDetail,
  type Attachment,
  type EventData,
  type EventKind,
  type TimelineEvent,
} from "../../lib/tracker";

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

export function FileRow({ file, onDelete }: { file: Attachment; onDelete: () => void }) {
  return (
    <li>
      <DocIcon />
      <div className="grow">
        <a href={downloadUrl(file.id)} download>
          {file.filename}
        </a>{" "}
        <span className="muted small">{formatBytes(file.size_bytes)}</span>
      </div>
      <Button variant="ghost" size="sm" aria-label={`Remove ${file.filename}`} onClick={onDelete}>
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

function EntryForm({ applicationId, start, onDone }: { applicationId: string; start: EntryKind; onDone: () => void }) {
  const m = useTrackerMutations();
  const [kind, setKind] = useState<EntryKind>(start);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [when, setWhen] = useState(nowLocalInput);
  const [data, setData] = useState<EventData>({});
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const event = await m.addEvent.mutateAsync({
        applicationId,
        body: { kind, title: title.trim(), body: body.trim(), occurred_at: new Date(when).toISOString(), data },
      });
      if (file) await m.upload.mutateAsync({ applicationId, file, eventId: event.id });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form className="panel stack entry-form-panel" aria-label="Add to timeline" onSubmit={submit}>
      <div className="form-grid">
        <SelectField
          label="What happened"
          value={kind}
          options={KINDS}
          onChange={(e) => {
            setKind(e.target.value as EntryKind);
            setData({});
          }}
        />
        <Field label="When" type="datetime-local" value={when} required onChange={(e) => setWhen(e.target.value)} />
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
        onChange={(e) => setBody(e.target.value)}
      />
      <div className="form-grid">
        <Field label="Title (optional)" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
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
        <Button type="button" variant="ghost" onClick={onDone}>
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
  const app = detail.application;
  const error = m.upload.error ?? m.deleteEvent.error ?? m.deleteAttachment.error;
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
        <EntryForm key={adding} applicationId={app.id} start={adding} onDone={() => onAdding(null)} />
      ) : null}
      <ol className="rows top timeline-rows">
        {detail.events.map((e) => {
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
                          <FileRow key={f.id} file={f} onDelete={() => m.deleteAttachment.mutate(f.id)} />
                        ))}
                      </ul>
                    ) : null}
                  </div>
                  <Menu
                    label={`Delete ${KIND_NAME[e.kind]} from ${formatDate(day)}`}
                    items={[{ label: "Delete", danger: true, onSelect: () => m.deleteEvent.mutate(e.id) }]}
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
