// SPDX-License-Identifier: Apache-2.0
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { AiError } from "../../components/AiError";
import { CopyButton } from "../../components/CopyButton";
import { DraftNotice } from "../../components/FormExtras";
import { CheckIcon, MailIcon } from "../../components/icons";
import { LoadError, StaleNotice } from "../../components/Load";
import { useToast } from "../../components/Toast";
import { Button, Field, Notice, SlideDrawer, TextAreaField } from "../../components/ui";
import { useAiSettings } from "../../lib/ai";
import { errorMessage } from "../../lib/api";
import { useDraft } from "../../lib/drafts";
import {
  draftFollowUp,
  mailtoLink,
  useFollowUpMutations,
  useQuiet,
  type FollowUpDraft,
  type FollowUpItem,
} from "../../lib/followups";

function DraftEditor({ item, onClose }: { item: FollowUpItem; onClose: () => void }) {
  // A plain draft is ready as soon as the drawer opens. It's free and only reads the tracker.
  const first = useQuery({
    queryKey: ["follow-up-draft", item.application_id],
    queryFn: () => draftFollowUp(item.application_id, "rules"),
    staleTime: Infinity,
    gcTime: 0,
  });
  if (first.data) return <DraftForm item={item} first={first.data} onClose={onClose} />;
  if (first.isError) return <LoadError error={first.error} onRetry={first.refetch} />;
  return <p className="muted">Writing a draft...</p>;
}

function DraftForm({ item, first, onClose }: { item: FollowUpItem; first: FollowUpDraft; onClose: () => void }) {
  const m = useFollowUpMutations();
  const ai = useAiSettings();
  const toast = useToast();
  const aiOn = Boolean(ai.data && ai.data.provider !== "none");
  const draft = useDraft(`follow-up-${item.application_id}`, { subject: first.subject, body: first.body });
  const { subject, body } = draft.value;
  const [warnings, setWarnings] = useState(first.warnings);
  /** The user's own text from before AI rewrote it. */
  const [before, setBefore] = useState<typeof draft.value | null>(null);

  async function rewrite() {
    try {
      const written = await m.draft.mutateAsync({ id: item.application_id, method: "ai" });
      setBefore(draft.dirty ? draft.value : null);
      setWarnings(written.warnings);
      draft.set({ subject: written.subject, body: written.body });
    } catch {
      // shown below
    }
  }

  return (
    <>
      <DraftNotice draft={draft} />
      {warnings.map((w) => (
        <Notice key={w} tone="info">
          {w}
        </Notice>
      ))}
      {first.to ? <p className="muted">To {first.to}</p> : null}
      <Field
        label="Subject"
        value={subject}
        readOnly={m.draft.isPending}
        onChange={(e) => draft.set((now) => ({ ...now, subject: e.target.value }))}
      />
      <TextAreaField
        label="Message"
        rows={12}
        value={body}
        readOnly={m.draft.isPending}
        onChange={(e) => draft.set((now) => ({ ...now, body: e.target.value }))}
      />
      {aiOn ? (
        <div className="row">
          <Button variant="ghost" size="sm" busy={m.draft.isPending} onClick={() => void rewrite()}>
            Write it with AI
          </Button>
          {before ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                draft.set(before);
                setBefore(null);
              }}
            >
              Put my text back
            </Button>
          ) : null}
        </div>
      ) : null}
      {m.draft.error ? <AiError error={m.draft.error} /> : null}
      {m.sent.error ? <Notice>{errorMessage(m.sent.error)}</Notice> : null}
      <div className="stack drawer-foot">
        <div className="row">
          <a className="btn btn-primary" href={mailtoLink({ ...first, subject, body })}>
            <MailIcon />
            Open in email
          </a>
          <CopyButton size="md" text={`Subject: ${subject}\n\n${body}`} label="Copy text">
            Copy text
          </CopyButton>
          <Button
            variant="ghost"
            busy={m.sent.isPending}
            onClick={async () => {
              try {
                await m.sent.mutateAsync({ id: item.application_id, subject, body });
                draft.done();
                toast.push(`Follow-up saved to ${item.title}`);
                onClose();
              } catch {
                // shown above
              }
            }}
          >
            <CheckIcon />I sent it
          </Button>
        </div>
        <p className="muted small">
          CareerLine never sends email. Send it yourself, then press &ldquo;I sent it&rdquo; so the tracker knows.
        </p>
      </div>
    </>
  );
}

/** Drafts a follow-up note for one quiet application. */
export function FollowUpDrawer({ item, onClose }: { item: FollowUpItem | null; onClose: () => void }) {
  return (
    <SlideDrawer
      open={Boolean(item)}
      title="Follow up"
      subtitle={
        item ? `${[item.title, item.company].filter(Boolean).join(", ")}. Quiet for ${item.days_quiet} days.` : undefined
      }
      onClose={onClose}
    >
      {item ? <DraftEditor item={item} onClose={onClose} /> : null}
    </SlideDrawer>
  );
}

function timesSent(n: number): string {
  return n === 1 ? "followed up once" : n === 2 ? "followed up twice" : `followed up ${n} times`;
}

/** Applications that have gone quiet. Each one opens a follow-up draft. */
export function FollowUpsList() {
  const list = useQuiet();
  const [open, setOpen] = useState<FollowUpItem | null>(null);
  if (!list.data && list.isError) return <LoadError error={list.error} onRetry={list.refetch} />;
  if (!list.data) return <p className="muted small">Loading...</p>;
  if (!list.data.length && !open) {
    return <p className="muted small">Nothing to follow up on. Applications show up here after 10 quiet days.</p>;
  }
  return (
    <>
      <StaleNotice query={list} />
      <ul className="rows" aria-label="Follow-ups">
        {list.data.map((item) => (
          <li key={item.application_id}>
            <div className="grow">
              <Link to={`/tracker/applications/${item.application_id}`} className="row-title">
                {item.title}
              </Link>
              <div className="muted small">{[item.company, item.contact_name].filter(Boolean).join(", ")}</div>
              <div className="small">
                Quiet for {item.days_quiet} days
                {item.follow_ups_sent ? `, ${timesSent(item.follow_ups_sent)}` : ""}
              </div>
            </div>
            <Button variant="secondary" size="sm" onClick={() => setOpen(item)}>
              {item.follow_ups_sent ? "Follow up again" : "Follow up"}
            </Button>
          </li>
        ))}
      </ul>
      <FollowUpDrawer item={open} onClose={() => setOpen(null)} />
    </>
  );
}
