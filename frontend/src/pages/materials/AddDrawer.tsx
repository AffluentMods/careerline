// SPDX-License-Identifier: Apache-2.0
/** Adds a line, a heading or a skill to one document, from a verified fact or in the user's own words. */
import { useState } from "react";
import { Link } from "react-router-dom";
import { LoadError, Placeholder } from "../../components/Load";
import { useToast } from "../../components/Toast";
import { Button, Notice, SelectField, SlideDrawer, TextAreaField } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { useDraft } from "../../lib/drafts";
import {
  factsFor,
  isResume,
  places,
  useMaterialsMutations,
  type DocDetail,
  type Place,
} from "../../lib/materials";
import { useLeave } from "../../lib/unsaved";
import { entryDates, entryTitle, metricText, useEntries } from "../../lib/vault";

export function AddDrawer({ doc, open, onClose }: { doc: DocDetail; open: boolean; onClose: () => void }) {
  return (
    <SlideDrawer
      open={open}
      title={isResume(doc) ? "Add to this resume" : "Add a paragraph"}
      subtitle="This only changes this document. Your vault stays as it is."
      onClose={onClose}
    >
      <AddForm doc={doc} />
    </SlideDrawer>
  );
}

function AddForm({ doc }: { doc: DocDetail }) {
  const all = places(doc);
  const leave = useLeave();
  const [where, setWhere] = useState(all[0]!.value);
  const place = all.find((p) => p.value === where) ?? all[0]!;
  return (
    <div className="stack">
      {all.length > 1 ? (
        <SelectField
          label="What to add"
          value={place.value}
          options={all.map((p) => ({ value: p.value, label: p.label }))}
          onChange={(e) => {
            const next = e.target.value;
            leave(() => setWhere(next));
          }}
        />
      ) : null}
      {place.kinds.length ? <Facts key={`facts-${place.value}`} doc={doc} place={place} /> : null}
      {place.words ? <OwnWords key={place.value} doc={doc} place={place} /> : null}
    </div>
  );
}

function Facts({ doc, place }: { doc: DocDetail; place: Place }) {
  const entries = useEntries();
  const m = useMaterialsMutations();
  const toast = useToast();
  if (entries.isPending) return <Placeholder label="Loading your facts" />;
  if (!entries.data) return <LoadError error={entries.error} onRetry={entries.refetch} />;
  const facts = factsFor(place, doc, entries.data);
  return (
    <section className="stack-sm">
      <h3>From your vault</h3>
      {facts.length ? (
        <ul className="rows tight">
          {facts.map((f) => {
            const more = metricText(f) || entryDates(f);
            return (
              <li key={f.id}>
                <div className="grow">
                  <div>{entryTitle(f)}</div>
                  {more ? <div className="muted small">{more}</div> : null}
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={`Add ${entryTitle(f)}`}
                  busy={m.addItem.isPending && m.addItem.variables?.fact_id === f.id}
                  disabled={m.addItem.isPending}
                  onClick={() =>
                    m.addItem.mutate(
                      { docId: doc.id, section: place.section, parent_id: place.parentId, fact_id: f.id },
                      { onSuccess: () => toast.push("Added.") },
                    )
                  }
                >
                  Add
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted">
          Every verified fact that fits here is already in. <Link to="/vault/experience">Open your vault</Link>
        </p>
      )}
      {m.addItem.error ? <Notice>{errorMessage(m.addItem.error)}</Notice> : null}
    </section>
  );
}

function OwnWords({ doc, place }: { doc: DocDetail; place: Place }) {
  const m = useMaterialsMutations();
  const toast = useToast();
  const draft = useDraft(`doc-${doc.id}-add-${place.value}`, "");
  const what = place.section === "paragraphs" ? "paragraph" : place.section === "summary" ? "summary" : "line";

  async function add() {
    try {
      await m.addItem.mutateAsync({
        docId: doc.id,
        section: place.section,
        parent_id: place.parentId,
        text: draft.value.trim(),
      });
      draft.reset();
      toast.push("Added.");
    } catch {
      // shown below
    }
  }

  return (
    <section className="stack-sm">
      <TextAreaField
        label="In your own words"
        rows={what === "line" ? 3 : 6}
        maxLength={2000}
        value={draft.value}
        hint="Only write what's true. It counts as your own statement."
        onChange={(e) => draft.set(e.target.value)}
      />
      <div>
        <Button size="sm" busy={m.addItem.isPending} disabled={!draft.value.trim()} onClick={() => void add()}>
          Add {what}
        </Button>
      </div>
      {m.addItem.error ? <Notice>{errorMessage(m.addItem.error)}</Notice> : null}
    </section>
  );
}
