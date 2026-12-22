// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { Button, Field, Notice, SelectField } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import {
  dueInWords,
  ROLE_LABEL,
  useContacts,
  useTrackerMutations,
  type ApplicationDetail,
  type ContactRole,
  type ReferralStatus,
} from "../../lib/tracker";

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
  const error = m.unlinkContact.error ?? m.updateReferral.error ?? m.deleteReferral.error;

  return (
    <>
      {error ? <Notice>{errorMessage(error)}</Notice> : null}
      <section>
        <h3>People</h3>
        {detail.contacts.length ? (
          <ul className="rows tight">
            {detail.contacts.map(({ contact, role }) => (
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
                  onClick={() => m.unlinkContact.mutate({ applicationId: app.id, contactId: contact.id })}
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
      {detail.referrals.length ? (
        <section>
          <h3>Referrals</h3>
          <ul className="rows tight">
            {detail.referrals.map((r) => (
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
                  onClick={() => m.deleteReferral.mutate(r.id)}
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
  const [contactId, setContactId] = useState("");
  const [role, setRole] = useState<ContactRole>("recruiter");
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<ReferralStatus>("to_ask");
  const [followUp, setFollowUp] = useState("");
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
        setContactId(id);
      }
      if (referral) {
        await m.addReferral.mutateAsync({
          applicationId: app.id,
          body: { contact_id: id, status, follow_up_on: followUp || null },
        });
      } else {
        await m.linkContact.mutateAsync({ applicationId: app.id, contactId: id, role });
      }
      onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form className="panel stack" onSubmit={submit}>
      <SelectField
        label={referral ? "Who's referring you" : "Person"}
        required
        value={contactId}
        placeholder="Choose someone"
        options={[
          { value: "new", label: "Someone new" },
          ...known.map((c) => ({ value: c.id, label: c.company ? `${c.name} (${c.company})` : c.name })),
        ]}
        onChange={(e) => setContactId(e.target.value)}
      />
      {contactId === "new" ? (
        <>
          <Field label="Name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
          <div className="form-grid">
            <Field label="Title (optional)" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
            <Field label="Email (optional)" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
        </>
      ) : null}
      {referral ? (
        <div className="form-grid">
          <SelectField
            label="Status"
            value={status}
            options={REFERRAL_STATUS}
            onChange={(e) => setStatus(e.target.value as ReferralStatus)}
          />
          <Field
            label="Follow up on (optional)"
            type="date"
            value={followUp}
            onChange={(e) => setFollowUp(e.target.value)}
          />
        </div>
      ) : (
        <SelectField label="Role" value={role} options={ROLES} onChange={(e) => setRole(e.target.value as ContactRole)} />
      )}
      {error ? <Notice>{error}</Notice> : null}
      <div className="row">
        <Button type="submit" busy={busy}>
          {referral ? "Add referral" : "Add person"}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
