// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { Button, Field, Notice, SlideDrawer } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { useDraft } from "../../lib/drafts";
import { useMaterialsMutations, type DocSummary } from "../../lib/materials";
import { useLeave } from "../../lib/unsaved";

export function RenameDrawer({ doc, open, onClose }: { doc: Pick<DocSummary, "id" | "title">; open: boolean; onClose: () => void }) {
  return (
    <SlideDrawer open={open} title="Rename" subtitle="Only you see this name. It isn't in the file." onClose={onClose}>
      <RenameForm doc={doc} onClose={onClose} />
    </SlideDrawer>
  );
}

function RenameForm({ doc, onClose }: { doc: Pick<DocSummary, "id" | "title">; onClose: () => void }) {
  const m = useMaterialsMutations();
  const leave = useLeave();
  const draft = useDraft(null, doc.title);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await m.rename.mutateAsync({ id: doc.id, title: draft.value.trim() });
      draft.done();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      <Field label="Name" required maxLength={200} value={draft.value} onChange={(e) => draft.set(e.target.value)} />
      {error ? <Notice>{error}</Notice> : null}
      <div className="row drawer-foot">
        <Button type="submit" busy={m.rename.isPending} disabled={!draft.value.trim()}>
          Save name
        </Button>
        <Button type="button" variant="ghost" onClick={() => leave(onClose)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
