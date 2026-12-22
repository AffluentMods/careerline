// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ConfirmIdentity } from "../../components/ConfirmIdentity";
import { CopyButton } from "../../components/CopyButton";
import { LoadError, StaleNotice } from "../../components/Load";
import { Menu } from "../../components/Menu";
import { Button, ConfirmRow, Field, Notice, RadioRows, SelectField, SettingRow } from "../../components/ui";
import { ApiError, errorMessage } from "../../lib/api";
import {
  ACCESS_LEVELS,
  accessLevel,
  connectionSnippets,
  describeScopes,
  EXPIRY_OPTIONS,
  mcpUrl,
  parseExpiry,
  useApiKeys,
  useCreateApiKey,
  useRevokeApiKey,
  useUpdateApiKeyScopes,
  type AccessLevel,
  type ApiKey,
  type CreatedApiKey,
  type Scope,
} from "../../lib/apiAccess";
import { useAuthStatus, useMe } from "../../lib/auth";
import { formatAgo, formatDate, localDate } from "../../lib/tracker";
import { useUnsaved } from "../../lib/unsaved";
import { SettingsLayout } from "./SettingsLayout";

export function ApiAccessPage() {
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  return (
    <SettingsLayout
      at="api"
      sub="Let your own AI agent work in your account. Give each agent its own key, so you can revoke one without the others."
    >
      {created ? <NewKey created={created} onDone={() => setCreated(null)} /> : <CreateKey onCreated={setCreated} />}
      <Keys />
    </SettingsLayout>
  );
}

function CreateKey({ onCreated }: { onCreated: (k: CreatedApiKey) => void }) {
  const me = useMe();
  const status = useAuthStatus();
  const create = useCreateApiKey();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<Scope[]>(["read", "draft", "propose"]);
  const [expiry, setExpiry] = useState("90");
  const [confirming, setConfirming] = useState(false);

  async function run() {
    try {
      const k = await create.mutateAsync({ name: name.trim(), scopes, expires_in_days: parseExpiry(expiry) });
      setConfirming(false);
      setName("");
      onCreated(k);
    } catch (err) {
      if (err instanceof ApiError && err.code === "reauth_required") setConfirming(true);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void run();
  }

  const reauthError = create.error instanceof ApiError && create.error.code === "reauth_required";
  return (
    <SettingRow title="New key" hint="No key can touch your password, sign-in or other keys, or export all your data.">
      <form className="stack" onSubmit={submit}>
        <Field
          label="Name"
          placeholder="Claude on my laptop"
          maxLength={100}
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <LevelPicker name="new-key-level" scopes={scopes} onChange={setScopes} />
        <div className="key-create">
          <SelectField label="Expires after" options={EXPIRY_OPTIONS} value={expiry} onChange={(e) => setExpiry(e.target.value)} />
          {confirming ? null : (
            <Button type="submit" busy={create.isPending} disabled={!name.trim()}>
              Create key
            </Button>
          )}
        </div>
        {create.error && !reauthError ? <Notice>{errorMessage(create.error)}</Notice> : null}
      </form>
      {/* The password check is its own form, so it must sit outside the key form: a form nested in
          another makes the browser submit (and reload) the outer one instead. */}
      {confirming && me.data && status.data ? (
        <ConfirmIdentity
          user={me.data}
          status={status.data}
          action="create an API key"
          returnTo="/settings/api"
          onConfirmed={() => {
            setConfirming(false);
            void run();
          }}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
    </SettingRow>
  );
}

/** What a key may do, as one of three levels. A key with another mix keeps it until you pick a level. */
function LevelPicker({
  name,
  scopes,
  current,
  onChange,
}: {
  name: string;
  scopes: Scope[];
  /** What an existing key has now. */
  current?: Scope[];
  onChange: (s: Scope[]) => void;
}) {
  const custom = current && !accessLevel(current) ? current : null;
  const options: { value: AccessLevel | "custom"; label: string; hint: string }[] = [
    ...(custom ? [{ value: "custom" as const, label: "As it is now", hint: `${describeScopes(custom)}.` }] : []),
    ...ACCESS_LEVELS.map((l) => ({ value: l.level, label: l.label, hint: l.hint })),
  ];
  const level = accessLevel(scopes);
  return (
    <>
      <RadioRows
        legend="What it may do"
        name={name}
        value={level ?? "custom"}
        options={options}
        onChange={(v) => onChange(v === "custom" ? custom! : ACCESS_LEVELS.find((l) => l.level === v)!.scopes)}
      />
      {level === "full" ? (
        <div className="ask">
          Anyone with this key can change or delete anything in your job search, and nothing waits for your OK. Your
          backups are the way back from a mistake.
        </div>
      ) : null}
    </>
  );
}

function NewKey({ created, onDone }: { created: CreatedApiKey; onDone: () => void }) {
  const url = mcpUrl();
  // The key is shown once, so leaving before it's copied would lose it.
  const { release } = useUnsaved(true);
  const parts = [
    { label: "Server address (MCP)", text: url },
    ...connectionSnippets(url, created.token),
  ];
  return (
    <SettingRow title={`Your new key: ${created.name}`} hint="Paste it into your agent, then choose Done.">
      <Notice tone="success">
        Copy it now. This is the only time it&apos;s shown. CareerLine keeps only a fingerprint of it.
      </Notice>
      <div>
        <div className="row-between">
          <h3>API key</h3>
          <CopyButton text={created.token} label="Copy key" variant="ghost">
            Copy key
          </CopyButton>
        </div>
        <code className="secret" aria-label="API key">
          {created.token}
        </code>
      </div>
      {parts.map((p) => (
        <div key={p.label}>
          <div className="row-between">
            <h3>{p.label}</h3>
            <CopyButton text={p.text} label={`Copy ${p.label}`} variant="ghost" />
          </div>
          <code className="secret">{p.text}</code>
        </div>
      ))}
      <p className="muted">
        The agent must be able to reach this address. On a home network that means an AI app on one of your own devices,
        or one that reaches the server over a VPN such as Tailscale.
      </p>
      <div>
        <Button
          onClick={() => {
            release();
            onDone();
          }}
        >
          Done
        </Button>
      </div>
    </SettingRow>
  );
}

/** Change what an existing key may do. The key itself stays the same. */
function EditAccess({ k, onDone }: { k: ApiKey; onDone: () => void }) {
  const me = useMe();
  const status = useAuthStatus();
  const update = useUpdateApiKeyScopes();
  const [scopes, setScopes] = useState<Scope[]>(k.scopes);
  const [confirming, setConfirming] = useState(false);

  async function run() {
    try {
      await update.mutateAsync({ id: k.id, scopes });
      setConfirming(false);
      onDone();
    } catch (err) {
      if (err instanceof ApiError && err.code === "reauth_required") setConfirming(true);
    }
  }

  const reauthError = update.error instanceof ApiError && update.error.code === "reauth_required";
  return (
    <div className="stack">
      <form
        className="stack"
        aria-label={`Access for ${k.name}`}
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <LevelPicker name={`level-${k.id}`} scopes={scopes} current={k.scopes} onChange={setScopes} />
        <p className="muted">The key stays the same, so apps already using it keep working.</p>
        {confirming ? null : (
          <div className="row">
            <Button type="submit" busy={update.isPending} disabled={scopes === k.scopes}>
              Save access
            </Button>
            <Button type="button" variant="ghost" onClick={onDone}>
              Cancel
            </Button>
          </div>
        )}
        {update.error && !reauthError ? <Notice>{errorMessage(update.error)}</Notice> : null}
      </form>
      {/* Outside the form above: nested forms make the browser submit the outer one. */}
      {confirming && me.data && status.data ? (
        <ConfirmIdentity
          user={me.data}
          status={status.data}
          action="change what this key may do"
          returnTo="/settings/api"
          onConfirmed={() => {
            setConfirming(false);
            void run();
          }}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
    </div>
  );
}

function keyDates(k: ApiKey): string {
  const used = k.last_used_at ? `last used ${formatAgo(k.last_used_at)}` : "never used";
  const ends = k.expires_at
    ? `${k.expired ? "expired" : "expires"} ${formatDate(localDate(k.expires_at))}`
    : "never expires";
  return `Made ${formatAgo(k.created_at)}, ${used}, ${ends}`;
}

function KeyRow({ k }: { k: ApiKey }) {
  const revoke = useRevokeApiKey();
  const [open, setOpen] = useState<"edit" | "revoke" | null>(null);
  return (
    <li>
      <div className="grow stack-sm">
        <div className="row-between row-top">
          <div>
            <div className="row">
              <span className="row-title">{k.name}</span>
              <span className={`badge${accessLevel(k.scopes) === "full" ? " badge-warn" : ""}`}>
                {describeScopes(k.scopes)}
              </span>
              {k.expired ? <span className="badge badge-warn">Expired</span> : null}
            </div>
            <div className="muted small">{keyDates(k)}</div>
            <div className="muted small">
              Starts with <code>{k.prefix}</code>
            </div>
            {k.conversation_id ? (
              <Link to={`/assistant/${k.conversation_id}`}>
                {k.pending_proposals
                  ? `${k.pending_proposals} proposed change${k.pending_proposals === 1 ? "" : "s"} waiting for you`
                  : "See its proposed changes"}
              </Link>
            ) : null}
          </div>
          <Menu
            label={`Change or revoke ${k.name}`}
            items={[
              { label: "Change access", onSelect: () => setOpen("edit") },
              { label: "Revoke", danger: true, onSelect: () => setOpen("revoke") },
            ]}
          />
        </div>
        {open === "edit" ? <EditAccess k={k} onDone={() => setOpen(null)} /> : null}
        {open === "revoke" ? (
          <ConfirmRow
            action="Revoke"
            busy={revoke.isPending}
            onConfirm={() => revoke.mutate(k.id)}
            onCancel={() => setOpen(null)}
          >
            Apps using this key stop working at once.
          </ConfirmRow>
        ) : null}
        {revoke.error ? <Notice>{errorMessage(revoke.error)}</Notice> : null}
      </div>
    </li>
  );
}

function Keys() {
  const keys = useApiKeys();
  return (
    <SettingRow
      title="Your keys"
      hint="Revoking a key stops it at once. Changes it already proposed stay in the Assistant for you to decide."
    >
      {keys.isError && !keys.data ? <LoadError error={keys.error} onRetry={keys.refetch} /> : null}
      <StaleNotice query={keys} />
      {keys.data?.length === 0 ? <p className="muted">No keys yet.</p> : null}
      {keys.data?.length ? (
        <ul className="rows top" aria-label="API keys">
          {keys.data.map((k) => (
            <KeyRow key={k.id} k={k} />
          ))}
        </ul>
      ) : null}
    </SettingRow>
  );
}
