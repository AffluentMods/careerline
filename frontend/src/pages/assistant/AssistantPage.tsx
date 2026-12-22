// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent, type KeyboardEvent } from "react";
import { Link, NavLink, useLocation, useNavigate, useParams } from "react-router-dom";
import { AiError } from "../../components/AiError";
import { CopyButton } from "../../components/CopyButton";
import { CloseIcon, DocIcon, PlusIcon } from "../../components/icons";
import { LoadError, StaleNotice } from "../../components/Load";
import { Menu } from "../../components/Menu";
import { PageHead, SectionMenu } from "../../components/PageHead";
import { Button, ConfirmRow, FullPageLoader, Notice } from "../../components/ui";
import { useAiSettings } from "../../lib/ai";
import { errorMessage } from "../../lib/api";
import {
  SUGGESTIONS,
  useAssistantMutations,
  useConversation,
  useConversations,
  type ChatAttachment,
  type ChatItem,
} from "../../lib/assistant";
import { useDraft } from "../../lib/drafts";

/** How each kind of change is asked about, and what its button says. */
const CHANGES: Record<string, { ask: string; yes: string }> = {
  create_reminder: { ask: "Add this reminder?", yes: "Add reminder" },
  move_application: { ask: "Move this application?", yes: "Move it" },
  add_note: { ask: "Add this note?", yes: "Add note" },
  save_job: { ask: "Save this job?", yes: "Save job" },
  track_job: { ask: "Track this job?", yes: "Track job" },
  update_profile: { ask: "Change your profile?", yes: "Change profile" },
};
const OTHER_CHANGE = { ask: "Make this change?", yes: "Confirm" };

const LOOKED_AT: Record<string, string> = {
  list_due: "what's due",
  list_applications: "your applications",
  get_application: "one of your applications",
  search_jobs: "your jobs",
  get_job: "a job posting",
  get_vault_facts: "your vault",
};

const PROMISE = "It reads your search and suggests changes. Nothing changes until you confirm.";

export function AssistantPage() {
  const { id } = useParams();
  const ai = useAiSettings();
  const conversations = useConversations();
  const m = useAssistantMutations();
  const navigate = useNavigate();

  if (ai.isPending) return <FullPageLoader />;
  // Not knowing whether AI is on isn't the same as knowing that it's off.
  if (!ai.data) {
    return (
      <div className="page">
        <PageHead inBar title="Assistant" sub={PROMISE} />
        <LoadError error={ai.error} onRetry={ai.refetch} />
      </div>
    );
  }
  const aiOn = ai.data.provider !== "none";
  const list = conversations.data ?? [];
  // Changes proposed through API keys need deciding even when no AI provider is set up here.
  const visible = aiOn ? list : list.filter((c) => c.source === "api");

  if (!aiOn && !visible.length) return <NotSetUp />;

  const startNew = () => m.create.mutate(undefined, { onSuccess: (c) => navigate(`/assistant/${c.id}`) });

  return (
    <div className="page">
      <div className="split chat">
        <aside className="split-side chat-side" aria-label="Conversations">
          <h1>Assistant</h1>
          {aiOn ? (
            <Button variant="secondary" className="chat-new" busy={m.create.isPending} onClick={startNew}>
              <PlusIcon />
              New conversation
            </Button>
          ) : (
            <p className="muted small chat-off">
              Chatting needs an AI model. <Link to="/settings/ai">Choose one</Link>
            </p>
          )}
          {m.create.error ? <Notice>{errorMessage(m.create.error)}</Notice> : null}
          {conversations.isError && !conversations.data ? (
            <LoadError error={conversations.error} onRetry={conversations.refetch} />
          ) : null}
          <nav className="idx" aria-label="Your conversations">
            {visible.map((c) => (
              <NavLink key={c.id} to={`/assistant/${c.id}`}>
                {c.title}
              </NavLink>
            ))}
          </nav>
          {visible.length ? (
            <SectionMenu
              label="Conversations"
              value={id ? `/assistant/${id}` : "/assistant"}
              tabs={[
                { to: "/assistant", label: "Pick a conversation" },
                ...visible.map((c) => ({ to: `/assistant/${c.id}`, label: c.title })),
              ]}
            />
          ) : null}
        </aside>
        {id ? (
          <Chat key={id} id={id} canChat={aiOn} />
        ) : (
          <div className="chat-pane">
            <div className="chat-welcome">
              <p className="muted">{PROMISE}</p>
              {aiOn ? <Suggestions /> : <p>Pick a conversation to see what&apos;s waiting for you.</p>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function NotSetUp() {
  return (
    <div className="page">
      <PageHead inBar title="Assistant" sub={PROMISE} />
      <div className="assistant-off">
        <section>
          <h2>Connect an AI model to start</h2>
          <p className="muted">
            Use your own Claude or OpenAI key, or a local model through Ollama. Everything else in CareerLine works
            without it.
          </p>
          <Link className="btn btn-primary" to="/settings/ai">
            Choose a model
          </Link>
        </section>
        <section>
          <h2>Examples of what you can ask</h2>
          <ul className="examples muted">
            {SUGGESTIONS.map((s) => (
              <li key={s}>&ldquo;{s}&rdquo;</li>
            ))}
          </ul>
          <p className="muted">It never sends messages for you.</p>
        </section>
      </div>
    </div>
  );
}

function Suggestions() {
  const m = useAssistantMutations();
  const navigate = useNavigate();
  const start = (text: string) =>
    m.create.mutate(undefined, { onSuccess: (c) => navigate(`/assistant/${c.id}`, { state: { ask: text } }) });
  return (
    <section>
      <h2>What you can ask</h2>
      <ul className="rows">
        {SUGGESTIONS.map((s) => (
          <li key={s}>
            <button type="button" className="pick-row" disabled={m.create.isPending} onClick={() => start(s)}>
              {s}
            </button>
          </li>
        ))}
      </ul>
      <p className="muted">It never sends messages for you.</p>
      {m.create.error ? <Notice>{errorMessage(m.create.error)}</Notice> : null}
    </section>
  );
}

function Files({ names, label }: { names: string[]; label: string }) {
  return (
    <ul className="chat-files" aria-label={label}>
      {names.map((name, i) => (
        <li key={`${name}-${i}`} className="badge">
          <DocIcon />
          <span>{name}</span>
        </li>
      ))}
    </ul>
  );
}

/** Every word the change would save, so nothing is agreed to unseen. */
function Details({ item }: { item: ChatItem }) {
  if (!item.details?.length) return null;
  return (
    <dl className="change-details">
      {item.details.map((d, i) => (
        <div key={i}>
          <dt>{d.label}</dt>
          <dd className="plain-text">{d.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Change({ item }: { item: ChatItem }) {
  const m = useAssistantMutations();
  const change = CHANGES[item.tool ?? ""] ?? OTHER_CHANGE;
  const decide = (confirm: boolean) => m.decide.mutate({ actionId: item.id, confirm });
  const deciding = (confirm: boolean) => m.decide.isPending && m.decide.variables?.confirm === confirm;
  if (item.status !== "pending") {
    return (
      <li className="chat-decided">
        <p>{item.text}</p>
        {item.details?.length ? (
          <details>
            <summary>What it wrote</summary>
            <Details item={item} />
          </details>
        ) : null}
        <p className="muted small">
          {item.status === "confirmed" ? "Done" : item.status === "rejected" ? "You said no" : "Couldn't be done"}
          {item.result ? `: ${item.result}` : ""}
        </p>
      </li>
    );
  }
  return (
    <li className="ask row-between chat-ask">
      <div className="grow">
        <p className="strong">{change.ask}</p>
        <p>{item.text}</p>
        <Details item={item} />
        {m.decide.error ? <Notice>{errorMessage(m.decide.error)}</Notice> : null}
      </div>
      <div className="row nowrap">
        <Button size="sm" busy={deciding(true)} disabled={m.decide.isPending} onClick={() => decide(true)}>
          {change.yes}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          busy={deciding(false)}
          disabled={m.decide.isPending}
          onClick={() => decide(false)}
        >
          No thanks
        </Button>
      </div>
    </li>
  );
}

function Message({ item }: { item: ChatItem }) {
  if (item.role === "tool") {
    return (
      <li className="muted small">
        Looked at {LOOKED_AT[item.tool ?? ""] ?? item.tool?.replaceAll("_", " ")}.
      </li>
    );
  }
  if (item.role === "action") return <Change item={item} />;
  const mine = item.role === "user";
  return (
    <li className={mine ? "chat-mine" : "chat-reply"}>
      <span className="sr-only">{mine ? "You:" : "Assistant:"}</span>
      {item.attachments?.length ? <Files names={item.attachments} label="Attached files" /> : null}
      {item.text ? <p className="plain-text">{item.text}</p> : null}
      {mine ? null : (
        <div>
          <CopyButton text={item.text} label="Copy this answer" variant="ghost" />
        </div>
      )}
    </li>
  );
}

function Chat({ id, canChat }: { id: string; canChat: boolean }) {
  const conv = useConversation(id);
  const m = useAssistantMutations();
  const navigate = useNavigate();
  const location = useLocation();
  const draft = useDraft(`chat-${id}`, "", { ask: false });
  const { value: text, set: setText } = draft;
  const ask = (location.state as { ask?: string } | null)?.ask;
  const asked = useRef(false);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const count = conv.data?.messages.length ?? 0;

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [count, m.send.isPending]);

  // An example question that was clicked goes out by itself, once.
  const { mutate: send } = m.send;
  const empty = conv.data !== undefined && count === 0;
  useEffect(() => {
    if (!ask || asked.current || !empty || !canChat) return;
    asked.current = true;
    navigate(location.pathname, { replace: true, state: null });
    send({ id, text: ask }, { onError: () => setText(ask) });
  }, [ask, empty, canChat, id, location.pathname, navigate, send, setText]);

  if (conv.isPending) return <FullPageLoader />;
  if (!conv.data) return <LoadError error={conv.error} onRetry={conv.refetch} />;
  const c = conv.data;

  async function addFiles(picked: File[]) {
    if (!picked.length) return;
    setUploadError(null);
    const remaining = Math.max(0, 5 - attachments.length);
    if (remaining === 0) {
      setUploadError("You can attach up to 5 files per message.");
      return;
    }
    for (const file of picked.slice(0, remaining)) {
      try {
        const extracted = await m.extract.mutateAsync(file);
        setAttachments((cur) => [...cur, extracted]);
      } catch (err) {
        setUploadError(errorMessage(err));
      }
    }
  }

  async function onPickFiles(e: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    await addFiles(picked);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragOver(false);
    if (!canChat || c.source === "api" || c.pending || m.send.isPending) return;
    void addFiles(Array.from(e.dataTransfer.files ?? []));
  }

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const message = text.trim();
    if ((!message && !attachments.length) || c.pending) return;
    const files = attachments;
    setText("");
    setAttachments([]);
    setUploadError(null);
    try {
      await m.send.mutateAsync({ id: c.id, text: message, attachments: files });
    } catch {
      setText(message);
      setAttachments(files);
    }
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  }

  const full = attachments.length >= 5;
  const blocked = Boolean(c.pending) || m.send.isPending;
  return (
    <section
      className={`chat-pane${dragOver ? " is-over" : ""}`}
      aria-label={c.title}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
    >
      <header className="row-between">
        <h2>{c.title}</h2>
        <Menu
          label="More for this conversation"
          items={[{ label: "Delete conversation", danger: true, onSelect: () => setDeleting(true) }]}
        />
      </header>
      {deleting ? (
        <ConfirmRow
          action="Delete"
          busy={m.remove.isPending}
          onConfirm={() => m.remove.mutate(c.id, { onSuccess: () => navigate("/assistant") })}
          onCancel={() => setDeleting(false)}
        >
          Delete this conversation? Changes you confirmed stay.
        </ConfirmRow>
      ) : null}
      {m.remove.error ? <Notice>{errorMessage(m.remove.error)}</Notice> : null}
      <StaleNotice query={conv} />
      <ol className="chat-list" aria-live="polite">
        {c.messages.map((item) => (
          <Message key={item.id} item={item} />
        ))}
        {m.send.isPending ? (
          <>
            {m.send.variables.text ? (
              <li className="chat-mine">
                <span className="sr-only">You:</span>
                <p className="plain-text">{m.send.variables.text}</p>
              </li>
            ) : null}
            <li className="row muted">
              <span className="spinner" aria-hidden="true" /> Thinking
            </li>
          </>
        ) : null}
      </ol>
      <div ref={endRef} />
      {c.source === "api" ? (
        <p className="muted chat-foot">
          These changes were proposed by an AI agent using one of your API keys. Nothing happens until you confirm a
          change. <Link to="/settings/api">Manage API keys</Link>
        </p>
      ) : canChat ? (
        <form className="chat-foot" onSubmit={submit}>
          {uploadError ? <Notice>{uploadError}</Notice> : null}
          {m.send.error ? <AiError error={m.send.error} /> : null}
          {attachments.length ? (
            <ul className="chat-files" aria-label="Files ready to send">
              {attachments.map((a, idx) => (
                <li key={`${a.filename}-${idx}`} className="badge">
                  <DocIcon />
                  <span>
                    {a.filename}
                    {a.truncated ? " (shortened)" : ""}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${a.filename}`}
                    onClick={() => setAttachments((cur) => cur.filter((_, i) => i !== idx))}
                  >
                    <CloseIcon />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="composer">
            <input
              ref={fileRef}
              type="file"
              hidden
              accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
              multiple
              onChange={(e) => void onPickFiles(e)}
            />
            <textarea
              aria-label="Message"
              rows={1}
              maxLength={32_000}
              value={text}
              placeholder={c.pending ? "Answer the suggestion above first" : "Ask about your search"}
              disabled={blocked}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKey}
            />
            <div className="row nowrap">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                busy={m.extract.isPending}
                disabled={blocked || full}
                title="PDF, Word, text or Markdown, up to 5 files"
                onClick={() => fileRef.current?.click()}
              >
                Attach a file
              </Button>
              <Button
                type="submit"
                size="sm"
                busy={m.send.isPending}
                disabled={(!text.trim() && !attachments.length) || Boolean(c.pending) || m.extract.isPending}
              >
                Send
              </Button>
            </div>
          </div>
        </form>
      ) : null}
    </section>
  );
}
