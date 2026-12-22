// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent, type KeyboardEvent } from "react";
import { Link, NavLink, useLocation, useNavigate, useParams } from "react-router-dom";
import { CloseIcon, DocIcon } from "../../components/icons";
import { Button, FullPageLoader, Notice } from "../../components/ui";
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

export function AssistantPage() {
  const { id } = useParams();
  const ai = useAiSettings();
  const conversations = useConversations();
  const m = useAssistantMutations();
  const navigate = useNavigate();

  if (ai.isPending) return <FullPageLoader />;
  const aiOn = Boolean(ai.data && ai.data.provider !== "none");
  const list = conversations.data ?? [];
  // Changes proposed through API keys need deciding even when no AI provider is set up here.
  const visible = aiOn ? list : list.filter((c) => c.source === "api");

  return (
    <div className="page page-wide">
      <header className="page-head" style={{ marginBottom: 24 }}>
        <h1>Assistant</h1>
        <p className="muted">
          It reads your search and suggests changes. Nothing changes until you confirm.
        </p>
      </header>
      {!aiOn && visible.length === 0 ? (
        <div className="assistant-empty-grid">
          <div className="stack">
            <h2 style={{ fontSize: 23 }}>Connect an AI model to start</h2>
            <p className="muted">
              The assistant needs an AI provider. Use your own Claude or OpenAI key, or a local model through Ollama.
              Everything else in CareerLine works without it.
            </p>
            <div>
              <Link className="btn btn-primary" to="/settings/ai">
                Choose a model
              </Link>
            </div>
          </div>
          <div>
            <h2>What you can ask</h2>
            <ul className="rows-list" style={{ marginTop: 8 }}>
              {SUGGESTIONS.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
            <p className="muted small" style={{ marginTop: 14 }}>
              It never sends messages for you.
            </p>
          </div>
        </div>
      ) : null}
      {!aiOn && visible.length > 0 ? (
        <Notice tone="info">
          The assistant needs an AI provider. <Link to="/settings/ai">Turn one on in Settings &rarr; AI</Link>.
        </Notice>
      ) : null}
      {aiOn || visible.length ? (
        <div className="chat-layout">
          <aside className="chat-list" aria-label="Conversations">
            {aiOn ? (
              <Button
                variant="secondary"
                busy={m.create.isPending}
                onClick={async () => {
                  const c = await m.create.mutateAsync();
                  navigate(`/assistant/${c.id}`);
                }}
              >
                New conversation
              </Button>
            ) : null}
            <ul>
              {visible.map((c) => (
                <li key={c.id}>
                  <NavLink to={`/assistant/${c.id}`} className="chat-link">
                    {c.title}
                  </NavLink>
                </li>
              ))}
            </ul>
          </aside>
          {id ? <Chat key={id} id={id} canChat={aiOn} /> : aiOn ? <Welcome /> : null}
        </div>
      ) : null}
    </div>
  );
}

function Welcome() {
  const m = useAssistantMutations();
  const navigate = useNavigate();
  async function start(text: string) {
    const c = await m.create.mutateAsync();
    navigate(`/assistant/${c.id}`, { state: { draft: text } });
  }
  return (
    <section className="chat-panel chat-welcome">
      <p className="muted">Try one of these, or start a new conversation:</p>
      <div className="suggestions-grid">
        {SUGGESTIONS.map((s) => (
          <button key={s} className="suggestion" onClick={() => void start(s)}>
            {s}
          </button>
        ))}
      </div>
    </section>
  );
}

function Bubble({ item }: { item: ChatItem }) {
  const m = useAssistantMutations();
  const [copied, setCopied] = useState(false);
  if (item.role === "tool") {
    return <li className="chat-tool muted small">Looked up {item.tool?.replaceAll("_", " ")}</li>;
  }
  if (item.role === "action") {
    return (
      <li className={`chat-action chat-action-${item.status}`}>
        <p className="small kind-tag">Proposed change</p>
        <p>{item.text}</p>
        {item.status === "pending" ? (
          <div className="row">
            <Button
              busy={m.decide.isPending && m.decide.variables?.actionId === item.id && m.decide.variables.confirm}
              disabled={m.decide.isPending}
              onClick={() => m.decide.mutate({ actionId: item.id, confirm: true })}
            >
              Confirm
            </Button>
            <Button
              variant="secondary"
              disabled={m.decide.isPending}
              onClick={() => m.decide.mutate({ actionId: item.id, confirm: false })}
            >
              Reject
            </Button>
          </div>
        ) : (
          <p className="small muted">
            {item.status === "confirmed" ? "Done" : item.status === "rejected" ? "Rejected" : "Couldn't be applied"}
            {item.result ? `: ${item.result}` : ""}
          </p>
        )}
      </li>
    );
  }
  return (
    <li className={`chat-bubble chat-${item.role}`}>
      {item.attachments?.length ? (
        <ul className="chat-attachments" aria-label="Attached files">
          {item.attachments.map((name, i) => (
            <li key={`${name}-${i}`} className="badge">
              <DocIcon />
              <span>{name}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {item.text ? <p className="plain-text">{item.text}</p> : null}
      {item.role === "assistant" ? (
        <button
          className="link-btn small"
          onClick={() => {
            void navigator.clipboard?.writeText(item.text);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1800);
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      ) : null}
    </li>
  );
}

function Chat({ id, canChat }: { id: string; canChat: boolean }) {
  const conv = useConversation(id);
  const m = useAssistantMutations();
  const navigate = useNavigate();
  const location = useLocation();
  const [text, setText] = useState(() => (location.state as { draft?: string } | null)?.draft ?? "");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const count = conv.data?.messages.length ?? 0;

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [count, m.send.isPending]);

  if (conv.isPending) return <FullPageLoader />;
  if (conv.isError) return <Notice>{errorMessage(conv.error)}</Notice>;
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

  return (
    <section
      className={`chat-panel${dragOver ? " is-drop-over" : ""}`}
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
      <div className="row-between">
        <h2>{c.title}</h2>
        <button
          className="link-btn small"
          onClick={async () => {
            await m.remove.mutateAsync(c.id);
            navigate("/assistant");
          }}
        >
          Delete conversation
        </button>
      </div>
      <ol className="chat-messages" aria-live="polite">
        {c.messages.map((item) => (
          <Bubble key={item.id} item={item} />
        ))}
        {m.send.isPending ? (
          <li className="chat-bubble chat-assistant chat-thinking">
            <span className="spinner" aria-hidden="true" /> Thinking...
          </li>
        ) : null}
      </ol>
      <div ref={endRef} />
      {uploadError ? <Notice>{uploadError}</Notice> : null}
      {m.send.error ? <Notice>{errorMessage(m.send.error)}</Notice> : null}
      {m.decide.error ? <Notice>{errorMessage(m.decide.error)}</Notice> : null}
      {c.source === "api" ? (
        <p className="small muted">
          These changes were proposed by an AI agent using one of your API keys. Nothing happens until you confirm a
          change. <Link to="/settings/api">Manage API keys</Link>
        </p>
      ) : canChat ? (
        <form className="chat-composer" onSubmit={submit}>
          {attachments.length ? (
            <ul className="chat-attachments" aria-label="Files ready to send">
              {attachments.map((a, idx) => (
                <li key={`${a.filename}-${idx}`} className="badge">
                  <DocIcon />
                  <span>
                    {a.filename}
                    {a.truncated ? " (trimmed)" : ""}
                  </span>
                  <button
                    type="button"
                    className="chip-remove"
                    aria-label={`Remove ${a.filename}`}
                    onClick={() => setAttachments((cur) => cur.filter((_, i) => i !== idx))}
                  >
                    <CloseIcon />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="chat-input">
            <input
              ref={fileRef}
              type="file"
              className="sr-only"
              accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
              multiple
              onChange={(e) => void onPickFiles(e)}
            />
            <Button
              type="button"
              variant="secondary"
              busy={m.extract.isPending}
              disabled={Boolean(c.pending) || m.send.isPending || attachments.length >= 5}
              title="Attach a PDF, Word (.docx), text, or Markdown file (up to 5)"
              onClick={() => fileRef.current?.click()}
            >
              <DocIcon />
              Attach
            </Button>
            <label htmlFor="chat-text" className="sr-only">
              Message
            </label>
            <textarea
              id="chat-text"
              rows={2}
              maxLength={32_000}
              value={text}
              placeholder={
                c.pending
                  ? "Confirm or reject the proposed changes first."
                  : "Ask about your search, or attach a resume/file..."
              }
              disabled={Boolean(c.pending) || m.send.isPending}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKey}
            />
            <Button
              type="submit"
              busy={m.send.isPending}
              disabled={(!text.trim() && !attachments.length) || Boolean(c.pending) || m.extract.isPending}
            >
              Send
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
