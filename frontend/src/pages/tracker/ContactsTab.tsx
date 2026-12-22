// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { DraftNotice } from "../../components/FormExtras";
import { LoadError, StaleNotice } from "../../components/Load";
import { Menu } from "../../components/Menu";
import {
  Button,
  ConfirmRow,
  Field,
  FullPageLoader,
  Notice,
  SearchField,
  SlideDrawer,
  TextAreaField,
} from "../../components/ui";
import { errorMessage, fieldErrors } from "../../lib/api";
import { useDraft } from "../../lib/drafts";
import { webHref } from "../../lib/links";
import {
  ROLE_LABEL,
  STAGE_LABEL,
  useContacts,
  useTrackerMutations,
  type Contact,
  type ContactInput,
} from "../../lib/tracker";
import { useLeave } from "../../lib/unsaved";

export const EMPTY_CONTACT: ContactInput = {
  name: "",
  company: "",
  title: "",
  email: "",
  phone: "",
  linkedin_url: "",
  notes: "",
};

export function ContactForm({
  draftKey,
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  /** Names the draft: the contact's id, or "new". */
  draftKey: string;
  initial: ContactInput;
  submitLabel: string;
  onSubmit: (body: ContactInput) => Promise<unknown>;
  /** Closes the form: after saving, and on Cancel. */
  onCancel: () => void;
}) {
  const draft = useDraft(`contact-${draftKey}`, initial);
  const v = draft.value;
  const leave = useLeave();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errs = fieldErrors(error);
  const set = (k: keyof ContactInput) => (value: string) => draft.set((cur) => ({ ...cur, [k]: value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ ...v, name: v.name.trim() });
      draft.done();
      onCancel();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <DraftNotice draft={draft} />
      <Field label="Name" required maxLength={200} value={v.name} onChange={(e) => set("name")(e.target.value)} />
      <div className="form-grid">
        <Field label="Company (optional)" maxLength={200} value={v.company} onChange={(e) => set("company")(e.target.value)} />
        <Field label="Title (optional)" maxLength={200} value={v.title} onChange={(e) => set("title")(e.target.value)} />
        <Field
          label="Email (optional)"
          type="email"
          value={v.email}
          error={errs.email}
          onChange={(e) => set("email")(e.target.value)}
        />
        <Field label="Phone (optional)" type="tel" maxLength={50} value={v.phone} onChange={(e) => set("phone")(e.target.value)} />
      </div>
      <Field
        label="LinkedIn or profile link (optional)"
        type="url"
        placeholder="https://"
        value={v.linkedin_url}
        error={errs.linkedin_url}
        onChange={(e) => set("linkedin_url")(e.target.value)}
      />
      <TextAreaField label="Notes (optional)" rows={3} value={v.notes} onChange={(e) => set("notes")(e.target.value)} />
      <p className="muted small">Email and phone are encrypted in the database.</p>
      {error ? <Notice>{errorMessage(error)}</Notice> : null}
      <div className="row drawer-foot">
        <Button type="submit" busy={busy}>
          {submitLabel}
        </Button>
        <Button type="button" variant="ghost" onClick={() => leave(onCancel)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ContactRow({ contact: c, onEdit }: { contact: Contact; onEdit: () => void }) {
  const m = useTrackerMutations();
  const [deleting, setDeleting] = useState(false);
  return (
    <>
      <tr>
        <td>
          <div className="person">
            <span className="avatar-soft" aria-hidden="true">
              {c.name.charAt(0).toUpperCase()}
            </span>
            <div>
              <div className="row-title">{c.name}</div>
              <div className="muted small">{[c.title, c.company].filter(Boolean).join(", ")}</div>
            </div>
          </div>
        </td>
        <td>
          {c.links.map((l) => (
            <div key={l.application_id}>
              <Link to={`/tracker/applications/${l.application_id}`}>{l.title}</Link>
              <div className="muted small">
                {ROLE_LABEL[l.role]}, {STAGE_LABEL[l.stage].toLowerCase()}
              </div>
            </div>
          ))}
        </td>
        <td>
          {c.email ? (
            <div>
              <a href={`mailto:${c.email}`}>{c.email}</a>
            </div>
          ) : null}
          {c.phone ? <div className="muted small">{c.phone}</div> : null}
          {c.linkedin_url ? (
            <a className="small" href={webHref(c.linkedin_url)} target="_blank" rel="noopener noreferrer">
              Profile
            </a>
          ) : null}
        </td>
        <td className="contact-notes">{c.notes ? <p className="plain-text">{c.notes}</p> : null}</td>
        <td className="cell-action">
          <Menu
            label={`Edit or delete ${c.name}`}
            items={[
              { label: "Edit", onSelect: onEdit },
              { label: "Delete", danger: true, onSelect: () => setDeleting(true) },
            ]}
          />
        </td>
      </tr>
      {deleting ? (
        <tr>
          <td colSpan={5}>
            {m.deleteContact.error ? <Notice>{errorMessage(m.deleteContact.error)}</Notice> : null}
            <ConfirmRow
              action="Delete contact"
              busy={m.deleteContact.isPending}
              onConfirm={() => m.deleteContact.mutate(c.id)}
              onCancel={() => setDeleting(false)}
            >
              Delete {c.name}? They&apos;ll be removed from every application and referral.
            </ConfirmRow>
          </td>
        </tr>
      ) : null}
    </>
  );
}

export function ContactsTab({ onAdd }: { onAdd: () => void }) {
  const contacts = useContacts();
  const m = useTrackerMutations();
  const [editing, setEditing] = useState<Contact | null>(null);
  const [q, setQ] = useState("");
  if (contacts.isPending) return <FullPageLoader />;
  if (!contacts.data) return <LoadError error={contacts.error} onRetry={contacts.refetch} />;
  if (!contacts.data.length) {
    return (
      <div className="empty">
        <p>No contacts yet. Add recruiters, hiring managers, and the people who refer you.</p>
        <Button variant="secondary" onClick={onAdd}>
          Add your first contact
        </Button>
      </div>
    );
  }
  const needle = q.trim().toLowerCase();
  const roles = (c: Contact) => c.links.map((l) => `${l.title} ${ROLE_LABEL[l.role]}`).join(" ");
  const shown = contacts.data.filter((c) => `${c.name} ${c.company} ${c.title} ${roles(c)}`.toLowerCase().includes(needle));

  return (
    <>
      <StaleNotice query={contacts} />
      <div className="list-tools">
        <SearchField label="Search contacts" placeholder="Name, company or role" value={q} onChange={setQ} />
      </div>
      {shown.length ? (
        <table className="data-table stacks contacts-table">
          <thead>
            <tr>
              <th scope="col">Person</th>
              <th scope="col">Working on</th>
              <th scope="col">Reach them</th>
              <th scope="col">Your notes</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((c) => (
              <ContactRow key={c.id} contact={c} onEdit={() => setEditing(c)} />
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">Nobody matches &ldquo;{q.trim()}&rdquo;.</p>
      )}
      <SlideDrawer open={Boolean(editing)} title={editing ? `Edit ${editing.name}` : ""} onClose={() => setEditing(null)}>
        {editing ? (
          <ContactForm
            draftKey={editing.id}
            initial={{
              name: editing.name,
              company: editing.company,
              title: editing.title,
              email: editing.email,
              phone: editing.phone,
              linkedin_url: editing.linkedin_url,
              notes: editing.notes,
            }}
            submitLabel="Save contact"
            onCancel={() => setEditing(null)}
            onSubmit={(body) => m.updateContact.mutateAsync({ id: editing.id, body })}
          />
        ) : null}
      </SlideDrawer>
    </>
  );
}
