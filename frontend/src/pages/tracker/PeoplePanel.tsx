// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { DraftNotice } from "../../components/FormExtras";
import { Button, Field, Notice, SelectField } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { useDraft } from "../../lib/drafts";
import {
  dueInWords,
  ROLE_LABEL,
  trackerKeys,
  useContacts,
  useTrackerMutations,
  type ApplicationDetail,
  type ContactRole,
  type ReferralStatus,
} from "../../lib/tracker";
import { useUndo } from "../../lib/undo";
import { useLeave } from "../../lib/unsaved";

const ROLES = Object.entries(ROLE_LABEL).map(([value, label]) => ({ value, label }));
const REFERRAL_STATUS: { value: ReferralStatus; label: string }[] = [
  { value: "to_ask", label: "To ask" },
  { value: "asked", label: "Asked" },
  { value: "agreed", label: "Agreed" },
  { value: "submitted", label: "Submitted" },
  { value: "declined", label: "Declined" },
];

/** Who's involved in one application, and who is referring you. */
export function PeoplePanel({ detail }: { detail: ApplicationDetail }) {
  const app = detail.application;
  const m = useTrackerMutations();
  const [adding, setAdding] = useState<"person" | "referral" | null>(null);
  const undo = useUndo();
  const error = m.updateReferral.error;
  // One person can be on several applications, so the link has an id of its own.
  const linkId = (contactId: string) => `${app.id}/${contactId}`;
  const contacts = detail.contacts.filter((c) => !undo.isGone(linkId(c.contact.id)));
  const referrals = detail.referrals.filter((r) => !undo.isGone(r.id));

  return (
    <>
      {error ? <Notice>{errorMessage(error)}</Notice> : null}
      <section>
        <h3>People</h3>
        {contacts.length ? (
          <ul className="rows tight">
            {contacts.map(({ contact, role }) => (
              <li key={contact.id}>
                <div className="grow">
                  <div className="row-title">{contact.name}</div>
                  <div className="muted small">{[ROLE_LABEL[role], contact.title].filter(Boolean).join(", ")}</div>
                  {contact.email ? (
                    <a className="small" href={`mailto:${contact.email}`}>
                      {contact.email}
                    </a>
                  ) : null}
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove ${contact.name} from this application`}
                  onClick={() =>
                    undo.remove({
                      id: linkId(contact.id),
                      text: `Removed ${contact.name} from this application`,
                      path: `/tracker/applications/${app.id}/contacts/${contact.id}`,
                      refresh: [trackerKeys.all],
                    })
                  }
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Nobody yet. Add the recruiter or anyone who interviews you.</p>
        )}
      </section>
      {referrals.length ? (
        <section>
          <h3>Referrals</h3>
          <ul className="rows tight">
            {referrals.map((r) => (
              <li key={r.id}>
                <div className="grow">
                  <div className="row-title">{r.contact_name}</div>
                  {r.follow_up_on ? (
                    <div className="muted small">
                      Follow up {dueInWords({ due_on: r.follow_up_on, due_time: null })}
                    </div>
                  ) : null}
                </div>
                <select
                  className="referral-status"
                  aria-label={`Referral status for ${r.contact_name}`}
                  value={r.status}
                  onChange={(e) =>
                    m.updateReferral.mutate({ id: r.id, body: { status: e.target.value as ReferralStatus } })
                  }
                >
                  {REFERRAL_STATUS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove the referral from ${r.contact_name}`}
                  onClick={() =>
                    undo.remove({
                      id: r.id,
                      text: `Removed the referral from ${r.contact_name}`,
                      path: `/tracker/referrals/${r.id}`,
                      refresh: [trackerKeys.all],
                    })
                  }
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {adding ? (
        <PersonForm key={adding} detail={detail} referral={adding === "referral"} onDone={() => setAdding(null)} />
      ) : (
        <div className="row">
          <Button variant="secondary" onClick={() => setAdding("person")}>
            Add person
          </Button>
          <Button variant="secondary" onClick={() => setAdding("referral")}>
            Add referral
          </Button>
        </div>
      )}
    </>
  );
}

function PersonForm({
  detail,
  referral,
  onDone,
}: {
  detail: ApplicationDetail;
  referral: boolean;
  onDone: () => void;
}) {
  const app = detail.application;
  const m = useTrackerMutations();
  const contacts = useContacts();
  const taken = new Set(
    referral ? detail.referrals.map((r) => r.contact_id) : detail.contacts.map((c) => c.contact.id),
  );
  const known = (contacts.data ?? []).filter((c) => !taken.has(c.id));
  const leave = useLeave();
  const draft = useDraft(`${referral ? "referral" : "person"}-${app.id}`, {
    contactId: "",
    role: "recruiter" as ContactRole,
    name: "",
    title: "",
    email: "",
    status: "to_ask" as ReferralStatus,
    followUp: "",
  });
  const { contactId, role, name, title, email, status, followUp } = draft.value;
  const set = (change: Partial<typeof draft.value>) => draft.set((now) => ({ ...now, ...change }));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      let id = contactId;
      if (contactId === "new") {
        const created = await m.createContact.mutateAsync({
          name: name.trim(),
          title: title.trim(),
          email: email.trim(),
          company: app.company,
        });
        id = created.id;
        // If the next step fails, trying again must not create the same person twice.
        set({ contactId: id });
      }
      if (referral) {
        await m.addReferral.mutateAsync({
          applicationId: app.id,
          body: { contact_id: id, status, follow_up_on: followUp || null },
        });
      } else {
        await m.linkContact.mutateAsync({ applicationId: app.id, contactId: id, role });
      }
      draft.done();
      onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form className="panel stack" onSubmit={submit}>
      <DraftNotice draft={draft} />
      <SelectField
        label={referral ? "Who's referring you" : "Person"}
        required
        value={contactId}
        placeholder="Choose someone"
        options={[
          { value: "new", label: "Someone new" },
          ...known.map((c) => ({ value: c.id, label: c.company ? `${c.name} (${c.company})` : c.name })),
        ]}
        onChange={(e) => set({ contactId: e.target.value })}
      />
      {contactId === "new" ? (
        <>
          <Field label="Name" required maxLength={200} value={name} onChange={(e) => set({ name: e.target.value })} />
          <div className="form-grid">
            <Field label="Title (optional)" maxLength={200} value={title} onChange={(e) => set({ title: e.target.value })} />
            <Field label="Email (optional)" type="email" value={email} onChange={(e) => set({ email: e.target.value })} />
          </div>
        </>
      ) : null}
      {referral ? (
        <div className="form-grid">
          <SelectField
            label="Status"
            value={status}
            options={REFERRAL_STATUS}
            onChange={(e) => set({ status: e.target.value as ReferralStatus })}
          />
          <Field
            label="Follow up on (optional)"
            type="date"
            value={followUp}
            onChange={(e) => set({ followUp: e.target.value })}
          />
        </div>
      ) : (
        <SelectField label="Role" value={role} options={ROLES} onChange={(e) => set({ role: e.target.value as ContactRole })} />
      )}
      {error ? <Notice>{error}</Notice> : null}
      <div className="row">
        <Button type="submit" busy={busy}>
          {referral ? "Add referral" : "Add person"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => leave(onDone)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
