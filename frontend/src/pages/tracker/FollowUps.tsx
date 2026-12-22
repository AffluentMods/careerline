// SPDX-License-Identifier: Apache-2.0
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { CheckIcon, MailIcon } from "../../components/icons";
import { useToast } from "../../components/Toast";
import { Button, Field, Notice, SlideDrawer, TextAreaField } from "../../components/ui";
import { useAiSettings } from "../../lib/ai";
import { errorMessage } from "../../lib/api";
import {
  draftFollowUp,
  mailtoLink,
  useFollowUpMutations,
  useFollowUps,
  type FollowUpDraft,
  type FollowUpItem,
} from "../../lib/followups";

function DraftEditor({ item, onClose }: { item: FollowUpItem; onClose: () => void }) {
  const m = useFollowUpMutations();
  const ai = useAiSettings();
  const toast = useToast();
  const aiOn = Boolean(ai.data && ai.data.provider !== "none");
  // A plain draft is ready as soon as the drawer opens. It's free and only reads the tracker.
  const first = useQuery({
    queryKey: ["follow-up-draft", item.application_id],
    queryFn: () => draftFollowUp(item.application_id, "rules"),
    staleTime: Infinity,
    gcTime: 0,
  });
  const [edited, setEdited] = useState<FollowUpDraft | null>(null);
  const [copied, setCopied] = useState(false);
  const draft = edited ?? first.data;

  if (first.isError && !draft) return <Notice>{errorMessage(first.error)}</Notice>;
  if (!draft) return <p className="muted">Writing a draft...</p>;
  const update = (patch: Partial<FollowUpDraft>) => {
    setCopied(false);
    setEdited({ ...draft, ...patch });
  };

  return (
    <>
      {draft.warnings.map((w) => (
        <Notice key={w} tone="info">
          {w}
        </Notice>
      ))}
      {draft.to ? <p className="muted">To {draft.to}</p> : null}
      <Field label="Subject" value={draft.subject} onChange={(e) => update({ subject: e.target.value })} />
      <TextAreaField label="Message" rows={12} value={draft.body} onChange={(e) => update({ body: e.target.value })} />
      {aiOn ? (
        <div>
          <Button
            variant="ghost"
            size="sm"
            busy={m.draft.isPending}
            onClick={async () => {
              try {
                setEdited(await m.draft.mutateAsync({ id: item.application_id, method: "ai" }));
              } catch {
                // shown below
              }
            }}
          >
            Write it with AI
          </Button>
        </div>
      ) : null}
      {m.draft.error ? <Notice>{errorMessage(m.draft.error)}</Notice> : null}
      {m.sent.error ? <Notice>{errorMessage(m.sent.error)}</Notice> : null}
      <div className="stack drawer-foot">
        <div className="row">
          <a className="btn btn-primary" href={mailtoLink(draft)}>
            <MailIcon />
            Open in email
          </a>
          <Button
            variant="secondary"
            onClick={async () => {
              await navigator.clipboard?.writeText(`Subject: ${draft.subject}\n\n${draft.body}`);
              setCopied(true);
            }}
          >
            {copied ? "Copied" : "Copy text"}
          </Button>
          <Button
            variant="ghost"
            busy={m.sent.isPending}
            onClick={async () => {
              try {
                await m.sent.mutateAsync({ id: item.application_id, subject: draft.subject, body: draft.body });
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
  const list = useFollowUps();
  const [open, setOpen] = useState<FollowUpItem | null>(null);
  if (list.isError) return <Notice>{errorMessage(list.error)}</Notice>;
  if (list.isPending) return <p className="muted small">Loading...</p>;
  if (!list.data.length && !open) {
    return <p className="muted small">Nothing to follow up on. Applications show up here after 10 quiet days.</p>;
  }
  return (
    <>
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
