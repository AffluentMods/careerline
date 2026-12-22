// SPDX-License-Identifier: Apache-2.0
import { useMemo, useState, type FormEvent } from "react";
import { DraftNotice } from "../../components/FormExtras";
import { CheckIcon } from "../../components/icons";
import { LoadError, StaleNotice } from "../../components/Load";
import { Menu } from "../../components/Menu";
import {
  Button,
  Checkbox,
  ConfirmRow,
  Field,
  FullPageLoader,
  Notice,
  SlideDrawer,
  TextAreaField,
} from "../../components/ui";
import { errorMessage, fieldErrors } from "../../lib/api";
import { useDraft } from "../../lib/drafts";
import { useLeave } from "../../lib/unsaved";
import {
  KIND_LABEL,
  entryTitle,
  useEntries,
  useStories,
  useVaultMutations,
  type Entry,
  type Story,
  type StoryInput,
} from "../../lib/vault";

const STAR: { key: "situation" | "task" | "action" | "result" | "reflection"; label: string; hint: string }[] = [
  { key: "situation", label: "Situation", hint: "Where and when. Keep it short." },
  { key: "task", label: "Task", hint: "What you were responsible for." },
  { key: "action", label: "Action", hint: "What you did, in first person." },
  { key: "result", label: "Result", hint: "What changed. Numbers help." },
  { key: "reflection", label: "Reflection", hint: "What you learned or would do differently." },
];

export function parseTags(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const tag = part.trim().slice(0, 50);
    if (tag && !seen.has(tag.toLowerCase())) {
      seen.add(tag.toLowerCase());
      out.push(tag);
    }
  }
  return out.slice(0, 20);
}

export function StoriesSection({ adding, onAdding }: { adding: boolean; onAdding: (open: boolean) => void }) {
  const stories = useStories();
  const entries = useEntries();

  if (stories.isPending || entries.isPending) return <FullPageLoader />;
  if (!stories.data) return <LoadError error={stories.error} onRetry={stories.refetch} />;
  if (!entries.data) return <LoadError error={entries.error} onRetry={entries.refetch} />;

  const byId = new Map(entries.data.map((e) => [e.id, e]));

  return (
    <>
      <StaleNotice query={stories} />
      <p className="muted">Situation, task, action, result. Interview prep matches these to likely questions.</p>
      {stories.data.length ? (
        stories.data.map((s) => <StoryBlock key={s.id} story={s} byId={byId} entries={entries.data} />)
      ) : (
        <p className="muted vault-none">No stories yet. A good first one: the achievement you're proudest of.</p>
      )}
      <SlideDrawer
        open={adding}
        wide
        title="Add a story"
        subtitle="Fill in what you remember. You can finish it later."
        onClose={() => onAdding(false)}
      >
        <StoryForm entries={entries.data} onSaved={() => onAdding(false)} onCancel={() => onAdding(false)} />
      </SlideDrawer>
    </>
  );
}

function StoryBlock({ story, byId, entries }: { story: Story; byId: Map<string, Entry>; entries: Entry[] }) {
  const m = useVaultMutations();
  const [open, setOpen] = useState<"edit" | "delete" | null>(null);
  const error = m.updateStory.error ?? m.removeStory.error;
  const backing = story.entry_ids
    .map((id) => byId.get(id))
    .filter((e): e is Entry => Boolean(e))
    .map(entryTitle);
  return (
    <article className="entry story">
      <div className="row-between row-top">
        <div className="row">
          <h3>{story.title}</h3>
          {story.verified ? null : (
            <span className="badge badge-warn" title="Drafts are never used by the AI">
              Draft
            </span>
          )}
        </div>
        <Menu
          label={`Edit or delete: ${story.title}`}
          items={[
            { label: "Edit", onSelect: () => setOpen("edit") },
            {
              label: story.verified ? "Mark as draft" : "Verify",
              onSelect: () => m.updateStory.mutate({ id: story.id, body: { verified: !story.verified } }),
            },
            { label: "Delete", danger: true, onSelect: () => setOpen("delete") },
          ]}
        />
      </div>
      {open === "delete" ? (
        <ConfirmRow
          action="Delete"
          busy={m.removeStory.isPending}
          onConfirm={() => m.removeStory.mutate(story.id)}
          onCancel={() => setOpen(null)}
        >
          Delete this story?
        </ConfirmRow>
      ) : null}
      {error ? <Notice>{errorMessage(error)}</Notice> : null}
      <StoryFacts story={story} />
      {backing.length ? (
        <p className="backed">
          <CheckIcon />
          <span>Backed by: {backing.join("; ")}</span>
        </p>
      ) : null}
      {story.tags.length ? <p className="muted small">Tags: {story.tags.join(", ")}</p> : null}
      <SlideDrawer open={open === "edit"} wide title="Edit story" onClose={() => setOpen(null)}>
        <StoryForm story={story} entries={entries} onSaved={() => setOpen(null)} onCancel={() => setOpen(null)} />
      </SlideDrawer>
    </article>
  );
}

/** The parts of a story, with the result in bold. Also used in interview prep. */
export function StoryFacts({ story }: { story: Pick<Story, (typeof STAR)[number]["key"]> }) {
  return (
    <dl className="star">
      {STAR.filter(({ key }) => story[key]).map(({ key, label }) => (
        <div key={key}>
          <dt>{label}</dt>
          <dd className={key === "result" ? "strong" : undefined}>{story[key]}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What a new story starts with, for example when it answers an interview question. */
export interface StoryStart {
  /** Keeps this story's unsaved text apart from other new stories. */
  key: string;
  title: string;
  tags?: string[];
}

export function StoryForm({
  story,
  start,
  entries,
  onSaved,
  onCancel,
}: {
  story?: Story;
  start?: StoryStart;
  entries: Entry[];
  onSaved: (saved: Story) => void;
  onCancel: () => void;
}) {
  const m = useVaultMutations();
  const leave = useLeave();
  const draft = useDraft(`story-${story?.id ?? start?.key ?? "new"}`, {
    title: story?.title ?? start?.title ?? "",
    situation: story?.situation ?? "",
    task: story?.task ?? "",
    action: story?.action ?? "",
    result: story?.result ?? "",
    reflection: story?.reflection ?? "",
    tags: (story?.tags ?? start?.tags ?? []).join(", "),
    entry_ids: story?.entry_ids ?? [],
    verified: story?.verified ?? true,
  });
  const v = draft.value;
  const linked = useMemo(() => new Set(v.entry_ids), [v.entry_ids]);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<unknown>(null);
  const errs = fieldErrors(error);
  const busy = m.createStory.isPending || m.updateStory.isPending;

  const linkable = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return entries
      .filter((e) => e.kind !== "link" && e.kind !== "skill")
      .filter((e) => !needle || entryTitle(e).toLowerCase().includes(needle) || linked.has(e.id));
  }, [entries, filter, linked]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const body: StoryInput = { ...v, title: v.title.trim(), tags: parseTags(v.tags) };
    try {
      const saved = story
        ? await m.updateStory.mutateAsync({ id: story.id, body })
        : await m.createStory.mutateAsync(body);
      draft.done();
      onSaved(saved);
    } catch (err) {
      setError(err);
    }
  }

  return (
    <form onSubmit={submit}>
      <DraftNotice draft={draft} />
      <Field
        label="Title"
        required
        maxLength={200}
        value={v.title}
        error={errs.title}
        onChange={(e) => draft.set((cur) => ({ ...cur, title: e.target.value }))}
      />
      {STAR.map(({ key, label, hint }) => (
        <TextAreaField
          key={key}
          label={`${label} (optional)`}
          hint={hint}
          maxLength={4000}
          value={v[key]}
          error={errs[key]}
          onChange={(e) => draft.set((cur) => ({ ...cur, [key]: e.target.value }))}
        />
      ))}
      <Field
        label="Tags (optional)"
        hint="Comma separated, for example: leadership, incident response"
        value={v.tags}
        error={errs.tags}
        onChange={(e) => draft.set((cur) => ({ ...cur, tags: e.target.value }))}
      />
      <fieldset className="link-picker stack-sm">
        <legend>Based on these vault facts</legend>
        {entries.length > 8 ? (
          <Field label="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
        ) : null}
        {linkable.length ? (
          <ul>
            {linkable.map((e) => (
              <li key={e.id}>
                <Checkbox
                  checked={linked.has(e.id)}
                  onChange={(ev) =>
                    draft.set((cur) => ({
                      ...cur,
                      entry_ids: ev.target.checked
                        ? [...cur.entry_ids, e.id]
                        : cur.entry_ids.filter((id) => id !== e.id),
                    }))
                  }
                  label={
                    <>
                      {entryTitle(e)}
                      {!e.verified ? <span className="muted"> (draft)</span> : null}
                    </>
                  }
                  hint={KIND_LABEL[e.kind]}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">Add roles and achievements first, then link them here.</p>
        )}
      </fieldset>
      <Checkbox
        checked={v.verified}
        onChange={(e) => draft.set((cur) => ({ ...cur, verified: e.target.checked }))}
        label="I confirm this story is accurate"
        hint="Drafts are never used by the AI."
      />
      {error ? <Notice>{errorMessage(error)}</Notice> : null}
      <div className="row drawer-foot">
        <Button type="submit" busy={busy}>
          {story ? "Save story" : "Add story"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => leave(onCancel)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
