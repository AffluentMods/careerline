// SPDX-License-Identifier: Apache-2.0
import { useMemo, useState, type FormEvent } from "react";
import { CheckIcon } from "../../components/icons";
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
import { errorMessage } from "../../lib/api";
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
  if (stories.isError) return <Notice>{errorMessage(stories.error)}</Notice>;
  if (entries.isError) return <Notice>{errorMessage(entries.error)}</Notice>;

  const byId = new Map(entries.data.map((e) => [e.id, e]));

  return (
    <>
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
        <StoryForm entries={entries.data} onDone={() => onAdding(false)} />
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
        <StoryForm story={story} entries={entries} onDone={() => setOpen(null)} />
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

function StoryForm({ story, entries, onDone }: { story?: Story; entries: Entry[]; onDone: () => void }) {
  const m = useVaultMutations();
  const [title, setTitle] = useState(story?.title ?? "");
  const [star, setStar] = useState(() => ({
    situation: story?.situation ?? "",
    task: story?.task ?? "",
    action: story?.action ?? "",
    result: story?.result ?? "",
    reflection: story?.reflection ?? "",
  }));
  const [tags, setTags] = useState(story?.tags.join(", ") ?? "");
  const [linked, setLinked] = useState<Set<string>>(() => new Set(story?.entry_ids ?? []));
  const [verified, setVerified] = useState(story?.verified ?? true);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<unknown>(null);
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
    const body: StoryInput = {
      title: title.trim(),
      ...star,
      tags: parseTags(tags),
      entry_ids: [...linked],
      verified,
    };
    try {
      if (story) await m.updateStory.mutateAsync({ id: story.id, body });
      else await m.createStory.mutateAsync(body);
      onDone();
    } catch (err) {
      setError(err);
    }
  }

  return (
    <form onSubmit={submit}>
      <Field label="Title" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
      {STAR.map(({ key, label, hint }) => (
        <TextAreaField
          key={key}
          label={`${label} (optional)`}
          hint={hint}
          maxLength={4000}
          value={star[key]}
          onChange={(e) => setStar((cur) => ({ ...cur, [key]: e.target.value }))}
        />
      ))}
      <Field
        label="Tags (optional)"
        hint="Comma separated, for example: leadership, incident response"
        value={tags}
        onChange={(e) => setTags(e.target.value)}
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
                    setLinked((cur) => {
                      const next = new Set(cur);
                      if (ev.target.checked) next.add(e.id);
                      else next.delete(e.id);
                      return next;
                    })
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
        checked={verified}
        onChange={(e) => setVerified(e.target.checked)}
        label="I confirm this story is accurate"
        hint="Drafts are never used by the AI."
      />
      {error ? <Notice>{errorMessage(error)}</Notice> : null}
      <div className="row drawer-foot">
        <Button type="submit" busy={busy}>
          {story ? "Save story" : "Add story"}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
