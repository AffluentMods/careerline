// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { Button, Field, FullPageLoader, Notice, RadioRows, SelectField, SettingRow, Switch } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { webHref } from "../../lib/links";
import {
  browserTimeZone,
  hourLabel,
  SMTP_PRESETS,
  toInput,
  useNotifyLog,
  useNotifyMutations,
  useNotifySettings,
  WEBHOOK_KINDS,
  type Channel,
  type NotifyInput,
  type NotifySettings,
  type SmtpInput,
  type SmtpSecurity,
  type WebhookKind,
} from "../../lib/notify";
import { formatAgo } from "../../lib/tracker";
import { SettingsLayout } from "./SettingsLayout";

const CHANNEL_NAME: Record<Channel, string> = { email: "email", ntfy: "ntfy", webhook: "the webhook" };
const KIND_NAME: Record<string, string> = {
  digest: "Digest",
  matches: "Job matches",
  closing: "Closing soon",
  test: "Test",
};

export function NotificationsPage() {
  const settings = useNotifySettings();
  return (
    <SettingsLayout
      at="notifications"
      sub={`Sent only to the places you set here.${settings.data?.demo ? " Turned off in demo mode." : ""}`}
    >
      {settings.isPending ? <FullPageLoader /> : null}
      {settings.isError ? <Notice>{errorMessage(settings.error)}</Notice> : null}
      {settings.data ? <NotifyForm initial={settings.data} /> : null}
      <Log />
    </SettingsLayout>
  );
}

function supportedZones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    return [];
  }
}

function zones(current: string): string[] {
  return Array.from(new Set([current, "UTC", ...supportedZones()]));
}

type SmtpForm = Omit<SmtpInput, "password">;

const SECURITY_OPTIONS: { value: SmtpSecurity; label: string }[] = [
  { value: "starttls", label: "STARTTLS (usually port 587)" },
  { value: "tls", label: "TLS (usually port 465)" },
  { value: "none", label: "None (local servers only)" },
];

function blankSmtp(initial: NotifySettings): SmtpForm {
  const s = initial.smtp;
  return {
    host: s?.host ?? "",
    port: s?.port ?? 587,
    security: s?.security ?? "starttls",
    username: s?.username ?? "",
    from_address: s?.from_address ?? "",
  };
}

/** What to send for the mail server: undefined when nothing changed. */
export function smtpInput(
  mode: "server" | "own",
  form: SmtpForm,
  password: string | undefined,
  hadOwn: boolean,
  dirty: boolean,
): SmtpInput | undefined {
  if (mode === "server") return hadOwn ? { ...form, host: "", password: "" } : undefined;
  if (!dirty) return undefined;
  const out: SmtpInput = {
    host: form.host.trim(),
    port: form.port,
    security: form.security,
    username: form.username.trim(),
    from_address: form.from_address.trim(),
  };
  // An empty box means "keep the saved password", not "delete it".
  if (password) out.password = password;
  return out;
}

function NotifyForm({ initial }: { initial: NotifySettings }) {
  const m = useNotifyMutations();
  const fresh = !initial.digest_enabled && !initial.matches_enabled && initial.timezone === "UTC";
  const [form, setForm] = useState({
    timezone: fresh ? browserTimeZone() : initial.timezone,
    digest_enabled: initial.digest_enabled,
    digest_hour: initial.digest_hour,
    matches_enabled: initial.matches_enabled,
    match_min_score: initial.match_min_score,
    closing_enabled: initial.closing_enabled,
    email_enabled: initial.email_enabled,
    ntfy_enabled: initial.ntfy_enabled,
    webhook_enabled: initial.webhook_enabled,
    webhook_kind: initial.webhook_kind,
  });
  const [edits, setEdits] = useState<{ email_to?: string; ntfy_url?: string; ntfy_token?: string; webhook_url?: string }>(
    {},
  );
  const [smtpMode, setSmtpMode] = useState<"server" | "own">(
    initial.email_server === "own" || !initial.server_smtp ? "own" : "server",
  );
  const [smtp, setSmtp] = useState<SmtpForm>(() => blankSmtp(initial));
  const [smtpPassword, setSmtpPassword] = useState<string | undefined>(undefined);
  const [smtpDirty, setSmtpDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{
    channel: Channel;
    what: "test" | "digest";
    ok: boolean;
    error: string | null;
  } | null>(null);

  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => {
    setForm({ ...form, [k]: v });
    setSaved(false);
  };
  const edit = (k: keyof typeof edits, v: string) => {
    setEdits({ ...edits, [k]: v });
    setSaved(false);
  };
  const editSmtp = (patch: Partial<SmtpForm>) => {
    setSmtp({ ...smtp, ...patch });
    setSmtpDirty(true);
    setSaved(false);
  };
  const kindHint = WEBHOOK_KINDS.find((k) => k.value === form.webhook_kind)?.hint;
  const noChannel = !form.email_enabled && !form.ntfy_enabled && !form.webhook_enabled;
  const hadOwn = initial.email_server === "own";
  // Switching back to the server's mail server removes your own, so it needs a save.
  const unsaved =
    Object.keys(edits).length > 0 || smtpDirty || Boolean(smtpPassword) || (smtpMode === "server" && hadOwn);
  const [portText, setPortText] = useState(String(smtp.port));
  const preset = SMTP_PRESETS.find((p) => p.host === smtp.host.trim().toLowerCase());

  async function submit(e: FormEvent) {
    e.preventDefault();
    const body: NotifyInput = toInput(form, edits);
    const server = smtpInput(smtpMode, smtp, smtpPassword, hadOwn, smtpDirty || Boolean(smtpPassword));
    if (server) body.smtp = server;
    try {
      const out = await m.save.mutateAsync(body);
      setEdits({});
      setSmtp(blankSmtp(out));
      setPortText(String(out.smtp?.port ?? 587));
      setSmtpPassword(undefined);
      setSmtpDirty(false);
      setSaved(true);
    } catch {
      // shown below
    }
  }

  async function send(channel: Channel, what: "test" | "digest") {
    setTestResult(null);
    setSending(`${channel}:${what}`);
    try {
      const r = await m.test.mutateAsync({ channel, what });
      setTestResult({ channel, what, ...r });
    } catch (err) {
      setTestResult({ channel, what, ok: false, error: errorMessage(err) });
    } finally {
      setSending(null);
    }
  }

  const sendButtons = (channel: Channel) => (
    <SendButtons channel={channel} disabled={unsaved} sending={sending} onSend={send} />
  );

  return (
    <form onSubmit={submit}>
      <SettingRow
        title="Where to send"
        hint={
          initial.private_targets_allowed
            ? "Pick at least one."
            : "Pick at least one. Private network addresses, like a home-lab ntfy, are blocked unless the server owner allows them."
        }
      >
        <fieldset>
          <legend className="sr-only">Email</legend>
          <Switch
            label="Email"
            hint="From your own account, like Gmail or Outlook, or the server's"
            checked={form.email_enabled}
            onChange={(on) => set("email_enabled", on)}
          />
          {form.email_enabled ? (
            <div className="fieldset-body">
              <Field
                label="Send to"
                type="email"
                autoComplete="email"
                value={edits.email_to ?? initial.email_to}
                onChange={(e) => edit("email_to", e.target.value)}
              />
              {initial.server_smtp ? (
                <RadioRows
                  legend="Send it through"
                  name="mail-server"
                  value={smtpMode}
                  options={[
                    { value: "server", label: "This server's mail server", hint: "Set up by the server owner" },
                    { value: "own", label: "My own email account" },
                  ]}
                  onChange={(mode) => {
                    setSmtpMode(mode);
                    setSaved(false);
                  }}
                />
              ) : (
                <p className="muted">
                  This CareerLine server has no mail server of its own, so email is sent through your email account.
                </p>
              )}
              {smtpMode === "server" && initial.server_smtp ? null : (
                <>
                  <div className="row">
                    <span className="muted">Fill in for</span>
                    {SMTP_PRESETS.map((p) => (
                      <Button
                        key={p.label}
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          editSmtp({ host: p.host, port: p.port, security: p.security });
                          setPortText(String(p.port));
                        }}
                      >
                        {p.label}
                      </Button>
                    ))}
                  </div>
                  <div className="form-grid">
                    <Field
                      label="Server"
                      placeholder="smtp.gmail.com"
                      autoComplete="off"
                      spellCheck={false}
                      value={smtp.host}
                      onChange={(e) => editSmtp({ host: e.target.value })}
                    />
                    <Field
                      label="Port"
                      inputMode="numeric"
                      value={portText}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/\D/g, "").slice(0, 5);
                        setPortText(raw);
                        if (raw && Number(raw) >= 1 && Number(raw) <= 65535) editSmtp({ port: Number(raw) });
                      }}
                      onBlur={() => setPortText(String(smtp.port))}
                    />
                    <SelectField
                      label="Security"
                      value={smtp.security}
                      options={SECURITY_OPTIONS}
                      onChange={(e) => editSmtp({ security: e.target.value as SmtpSecurity })}
                    />
                    <Field
                      label="Username"
                      placeholder="you@gmail.com"
                      autoComplete="off"
                      spellCheck={false}
                      value={smtp.username}
                      onChange={(e) => editSmtp({ username: e.target.value })}
                    />
                    <Field
                      label="App password"
                      type="password"
                      autoComplete="new-password"
                      placeholder={initial.smtp?.has_password ? "Saved. Type to replace it." : ""}
                      hint={
                        preset ? (
                          <>
                            Not your normal password.{" "}
                            <a href={webHref(preset.help)} target="_blank" rel="noopener noreferrer">
                              Create a {preset.label} app password
                            </a>
                          </>
                        ) : (
                          "Stored encrypted. Never shown again or written to logs."
                        )
                      }
                      value={smtpPassword ?? ""}
                      onChange={(e) => {
                        setSmtpPassword(e.target.value);
                        setSaved(false);
                      }}
                    />
                    <Field
                      label="Send from (optional)"
                      type="email"
                      placeholder={smtp.username.includes("@") ? smtp.username : "you@example.com"}
                      hint="Leave empty to send from the username."
                      value={smtp.from_address}
                      onChange={(e) => editSmtp({ from_address: e.target.value })}
                    />
                  </div>
                </>
              )}
              {sendButtons("email")}
            </div>
          ) : null}
        </fieldset>

        <fieldset>
          <legend className="sr-only">Phone</legend>
          <Switch
            label="Phone, through ntfy"
            hint="Free, with ntfy.sh or your own server"
            checked={form.ntfy_enabled}
            onChange={(on) => set("ntfy_enabled", on)}
          />
          {form.ntfy_enabled ? (
            <div className="fieldset-body">
              <Field
                label="Topic address"
                placeholder="https://ntfy.sh/your-private-topic"
                hint="Your server and topic. Pick a long, hard-to-guess topic name: anyone who knows it can read your notifications."
                value={edits.ntfy_url ?? initial.ntfy_url}
                onChange={(e) => edit("ntfy_url", e.target.value)}
              />
              <Field
                label="Access token (optional)"
                type="password"
                autoComplete="off"
                hint="An ntfy access token (tk_...), or username:password."
                placeholder={initial.has_ntfy_token ? "Saved. Type to replace it." : ""}
                value={edits.ntfy_token ?? ""}
                onChange={(e) => edit("ntfy_token", e.target.value)}
              />
              {initial.has_ntfy_token && edits.ntfy_token === undefined ? (
                <button type="button" className="link-btn" onClick={() => edit("ntfy_token", "")}>
                  Remove saved token
                </button>
              ) : null}
              {sendButtons("ntfy")}
            </div>
          ) : null}
        </fieldset>

        <fieldset>
          <legend className="sr-only">Chat</legend>
          <Switch
            label="Discord, Slack or a webhook"
            hint="Posts to a channel, or any JSON address"
            checked={form.webhook_enabled}
            onChange={(on) => set("webhook_enabled", on)}
          />
          {form.webhook_enabled ? (
            <div className="fieldset-body">
              <SelectField
                label="Service"
                value={form.webhook_kind}
                options={WEBHOOK_KINDS.map((k) => ({ value: k.value, label: k.label }))}
                onChange={(e) => set("webhook_kind", e.target.value as WebhookKind)}
              />
              <Field
                label="Webhook address"
                type="password"
                autoComplete="off"
                hint={kindHint}
                placeholder={initial.webhook_hint ? `Saved (${initial.webhook_hint}). Paste to replace it.` : ""}
                value={edits.webhook_url ?? ""}
                onChange={(e) => edit("webhook_url", e.target.value)}
              />
              {sendButtons("webhook")}
            </div>
          ) : null}
        </fieldset>
        {testResult ? (
          testResult.ok ? (
            <Notice tone="success">
              {testResult.what === "digest" ? "Today's digest" : "A test"} was sent by {CHANNEL_NAME[testResult.channel]}.
              Check that it arrived.
            </Notice>
          ) : (
            <Notice>
              Sending by {CHANNEL_NAME[testResult.channel]} didn&apos;t work: {testResult.error}
            </Notice>
          )
        ) : null}
      </SettingRow>

      <SettingRow title="What to send" hint="Days with nothing to report are skipped.">
        <Switch
          label="Daily digest"
          hint="New matches, jobs closing soon, source errors and what's due"
          checked={form.digest_enabled}
          onChange={(on) => set("digest_enabled", on)}
        />
        {form.digest_enabled ? (
          <div className="form-grid">
            <SelectField
              label="Send at"
              value={String(form.digest_hour)}
              options={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hourLabel(h) }))}
              onChange={(e) => set("digest_hour", Number(e.target.value))}
            />
            <SelectField
              label="Time zone"
              value={form.timezone}
              options={zones(form.timezone).map((z) => ({ value: z, label: z.replaceAll("_", " ") }))}
              onChange={(e) => set("timezone", e.target.value)}
            />
          </div>
        ) : null}
        <Switch
          label="New strong matches"
          hint="Soon after a posting passes your filters and minimum score"
          checked={form.matches_enabled}
          onChange={(on) => set("matches_enabled", on)}
        />
        {form.digest_enabled || form.matches_enabled ? (
          <div className="narrow">
            <Field
              label="Minimum score for matches"
              type="number"
              min={0}
              max={100}
              hint="For the digest and match alerts. Counts your employer and job-detail points from Search setup."
              value={form.match_min_score}
              onChange={(e) => set("match_min_score", Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
            />
          </div>
        ) : null}
        <Switch
          label="Closing soon"
          hint={
            form.digest_enabled
              ? "Listed in the daily digest while that's on, not sent separately"
              : "3 days and 1 day before a saved job closes, at your digest hour"
          }
          checked={form.closing_enabled}
          onChange={(on) => set("closing_enabled", on)}
        />
      </SettingRow>

      {m.save.error ? <Notice>{errorMessage(m.save.error)}</Notice> : null}
      <div className="settings-save">
        <Button type="submit" busy={m.save.isPending} disabled={initial.demo && !noChannel}>
          Save notifications
        </Button>
        <span className="muted" role="status">
          {saved
            ? "Saved."
            : (form.digest_enabled || form.matches_enabled || form.closing_enabled) && noChannel
              ? "Turn on at least one place to send to."
              : ""}
        </span>
      </div>
    </form>
  );
}

function SendButtons({
  channel,
  disabled,
  sending,
  onSend,
}: {
  channel: Channel;
  disabled: boolean;
  sending: string | null;
  onSend: (c: Channel, what: "test" | "digest") => void;
}) {
  return (
    <div className="row">
      <Button
        type="button"
        size="sm"
        variant="secondary"
        busy={sending === `${channel}:test`}
        disabled={disabled || sending !== null}
        onClick={() => onSend(channel, "test")}
      >
        Send a test
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        busy={sending === `${channel}:digest`}
        disabled={disabled || sending !== null}
        onClick={() => onSend(channel, "digest")}
      >
        Send today&apos;s digest now
      </Button>
      {disabled ? <span className="muted small">Save first, then test.</span> : null}
    </div>
  );
}

function Log() {
  const log = useNotifyLog();
  if (!log.data?.length) return null;
  return (
    <section className="sec">
      <h2>Recently sent</h2>
      <ul className="rows">
        {log.data.slice(0, 15).map((e) => (
          <li key={e.id}>
            <div className="grow">
              <div className="row-title">{e.title}</div>
              <div className="muted small">
                {KIND_NAME[e.kind] ?? e.kind} by {CHANNEL_NAME[e.channel] ?? e.channel}, {formatAgo(e.created_at)}
                {e.detail ? `. ${e.detail}` : ""}
              </div>
            </div>
            <span className={`badge ${e.ok ? "badge-ok" : "badge-warn"}`}>{e.ok ? "Sent" : "Failed"}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
