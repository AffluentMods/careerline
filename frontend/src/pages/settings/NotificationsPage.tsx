// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { Button, Card, Checkbox, Field, FullPageLoader, Notice, SelectField } from "../../components/ui";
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
import { SettingsNav } from "./SettingsNav";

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
    <div className="page">
      <header className="page-head">
        <h1>Settings</h1>
      </header>
      <SettingsNav />
      <p className="muted">
        A morning digest of new matches, jobs closing soon, and what&apos;s due, plus alerts when strong matches
        arrive. Sent only to the places you set here.
      </p>
      {settings.isPending ? <FullPageLoader /> : null}
      {settings.isError ? <Notice>{errorMessage(settings.error)}</Notice> : null}
      {settings.data ? <NotifyForm initial={settings.data} /> : null}
      <LogCard />
    </div>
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
    <form className="stack" onSubmit={submit}>
      {initial.demo ? <Notice tone="info">Notifications are turned off in demo mode.</Notice> : null}
      <Card title="What to send">
        <div className="stack-sm">
          <Checkbox
            label="Daily digest"
            hint="New matches at or above your minimum score (with pay, location, distance and source), saved jobs closing within a week, jobs that closed, sources with errors, and what's due. Skipped on days with nothing to report."
            checked={form.digest_enabled}
            onChange={(e) => set("digest_enabled", e.target.checked)}
          />
          {form.digest_enabled ? (
            <div className="row-fields">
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
          <Checkbox
            label="New job matches"
            hint="An alert soon after a new posting passes your filters and reaches your minimum score. Checked every few minutes."
            checked={form.matches_enabled}
            onChange={(e) => set("matches_enabled", e.target.checked)}
          />
          {form.digest_enabled || form.matches_enabled ? (
            <div className="row-fields">
              <Field
                label="Minimum score for matches"
                type="number"
                min={0}
                max={100}
                hint="Used by the digest and match alerts. Includes your employer and job-detail adjustments (Jobs, Employers)."
                value={form.match_min_score}
                onChange={(e) => set("match_min_score", Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
              />
            </div>
          ) : null}
          <Checkbox
            label="Closing soon"
            hint={
              form.digest_enabled
                ? "Saved and tracked jobs with a closing date. While the daily digest is on, they're listed in it instead of sent separately."
                : "Saved and tracked jobs with a closing date: a reminder 3 days and 1 day before, at your digest hour."
            }
            checked={form.closing_enabled}
            onChange={(e) => set("closing_enabled", e.target.checked)}
          />
        </div>
      </Card>

      <Card
        title="Where to send it"
        description={
          initial.private_targets_allowed
            ? undefined
            : "Addresses on a private network (like a home-lab ntfy) are blocked unless the server owner allows them."
        }
      >
        <div className="stack">
          <fieldset className="channel">
            <legend className="sr-only">Email</legend>
            <Checkbox
              label="Email"
              hint="Sent from your own email account (Gmail, Outlook...) or the server's mail server. HTML with a plain-text copy."
              checked={form.email_enabled}
              onChange={(e) => set("email_enabled", e.target.checked)}
            />
            {form.email_enabled ? (
              <div className="channel-body">
                <Field
                  label="Send to"
                  type="email"
                  autoComplete="email"
                  value={edits.email_to ?? initial.email_to}
                  onChange={(e) => edit("email_to", e.target.value)}
                />
                <div className="mail-server">
                  <h3 className="section-title">Mail server</h3>
                  {initial.server_smtp ? (
                    <div className="segmented" role="radiogroup" aria-label="Mail server">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={smtpMode === "server"}
                        onClick={() => {
                          setSmtpMode("server");
                          setSaved(false);
                        }}
                      >
                        This server&apos;s
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={smtpMode === "own"}
                        onClick={() => {
                          setSmtpMode("own");
                          setSaved(false);
                        }}
                      >
                        My own account
                      </button>
                    </div>
                  ) : (
                    <p className="muted small">
                      This CareerLine server has no mail server of its own, so email is sent through your email
                      account.
                    </p>
                  )}
                  {smtpMode === "server" && initial.server_smtp ? (
                    <p className="muted small">Sent through the mail server the server owner set up.</p>
                  ) : (
                    <>
                      <div className="row small">
                        <span className="muted">Fill in for:</span>
                        {SMTP_PRESETS.map((p) => (
                          <button
                            key={p.label}
                            type="button"
                            className="link-btn"
                            onClick={() => {
                              editSmtp({ host: p.host, port: p.port, security: p.security });
                              setPortText(String(p.port));
                            }}
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                      <div className="form-grid smtp-grid">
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
                                .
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
                </div>
                {sendButtons("email")}
              </div>
            ) : null}
          </fieldset>

          <fieldset className="channel">
            <legend className="sr-only">ntfy</legend>
            <Checkbox
              label="ntfy push notifications"
              hint="Free phone notifications through ntfy.sh or your own ntfy server, including one in your home lab."
              checked={form.ntfy_enabled}
              onChange={(e) => set("ntfy_enabled", e.target.checked)}
            />
            {form.ntfy_enabled ? (
              <div className="channel-body">
                <Field
                  label="Topic address"
                  placeholder="https://ntfy.sh/your-private-topic"
                  hint="Your server and topic, like http://192.168.1.20:8080/careerline. Pick a long, hard-to-guess topic name: anyone who knows it can read your notifications."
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
                  <button type="button" className="link-btn small" onClick={() => edit("ntfy_token", "")}>
                    Remove saved token
                  </button>
                ) : null}
                {sendButtons("ntfy")}
              </div>
            ) : null}
          </fieldset>

          <fieldset className="channel">
            <legend className="sr-only">Chat webhook</legend>
            <Checkbox
              label="Chat webhook"
              hint="Post to a Discord or Slack channel, or any JSON endpoint."
              checked={form.webhook_enabled}
              onChange={(e) => set("webhook_enabled", e.target.checked)}
            />
            {form.webhook_enabled ? (
              <div className="channel-body">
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
        </div>
      </Card>

      {m.save.error ? <Notice>{errorMessage(m.save.error)}</Notice> : null}
      {saved ? <Notice tone="success">Saved.</Notice> : null}
      {(form.digest_enabled || form.matches_enabled || form.closing_enabled) && noChannel ? (
        <Notice tone="info">Choose at least one place to send notifications.</Notice>
      ) : null}
      <div>
        <Button type="submit" busy={m.save.isPending} disabled={initial.demo && !noChannel}>
          Save notification settings
        </Button>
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
        variant="secondary"
        busy={sending === `${channel}:test`}
        disabled={disabled || sending !== null}
        onClick={() => onSend(channel, "test")}
      >
        Send a test
      </Button>
      <Button
        type="button"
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

function LogCard() {
  const log = useNotifyLog();
  if (!log.data?.length) return null;
  return (
    <Card title="Recently sent" description="What was sent and whether it got through. Never includes passwords or tokens.">
      <ul className="files">
        {log.data.slice(0, 15).map((e) => (
          <li key={e.id} className="file">
            <span className={`badge ${e.ok ? "badge-ok" : "badge-warn"}`}>{e.ok ? "Sent" : "Failed"}</span>{" "}
            <span>{e.title}</span>{" "}
            <span className="muted small">
              {KIND_NAME[e.kind] ?? e.kind} by {CHANNEL_NAME[e.channel] ?? e.channel} ·{" "}
              {new Date(e.created_at).toLocaleString()}
              {e.detail ? ` · ${e.detail}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
