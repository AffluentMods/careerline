// SPDX-License-Identifier: Apache-2.0
import { memo, useCallback, useState, type FormEvent } from "react";
import { SaveBar } from "../../components/FormExtras";
import { LoadError, StaleNotice } from "../../components/Load";
import { Button, Field, FullPageLoader, Notice, RadioRows, SelectField, SettingRow, Switch } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { useDraft } from "../../lib/drafts";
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
import { useUnsaved } from "../../lib/unsaved";
import { SettingsLayout } from "./SettingsLayout";

const CHANNEL_NAME: Record<Channel, string> = { email: "email", ntfy: "ntfy", webhook: "the webhook" };
const KIND_NAME: Record<string, string> = {
  digest: "Digest",
  matches: "Job matches",
  closing: "Closing soon",
  interview: "Interview alert",
  alert: "Alert",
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
      {settings.isError && !settings.data ? <LoadError error={settings.error} onRetry={settings.refetch} /> : null}
      <StaleNotice query={settings} />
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

/** Hundreds of zones, so typing elsewhere in the form must not build this list again. */
const TimeZone = memo(function TimeZone({ value, onPick }: { value: string; onPick: (zone: string) => void }) {
  return (
    <SelectField
      label="Time zone"
      value={value}
      options={zones(value).map((z) => ({ value: z, label: z.replaceAll("_", " ") }))}
      onChange={(e) => onPick(e.target.value)}
    />
  );
});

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

type Secret = "ntfy_token" | "webhook_url";
const NO_SECRETS = { ntfy_token: "", webhook_url: "", smtp_password: "" };

const LEAD_TIMES = [
  [15, "15 minutes"],
  [30, "30 minutes"],
  [60, "1 hour"],
  [120, "2 hours"],
  [180, "3 hours"],
  [1440, "1 day"],
] as const;

export function leadOptions(current: number): { value: string; label: string }[] {
  const all: [number, string][] = LEAD_TIMES.map(([n, label]) => [n, label]);
  if (!all.some(([n]) => n === current)) all.push([current, `${current} minutes`]);
  return all.sort((a, b) => a[0] - b[0]).map(([n, label]) => ({ value: String(n), label: `${label} before` }));
}

/** The settings as the form shows them. Saved secrets never come back from the server. */
function toForm(s: NotifySettings) {
  const fresh = !s.digest_enabled && !s.matches_enabled && s.timezone === "UTC";
  return {
    form: {
      timezone: fresh ? browserTimeZone() : s.timezone,
      digest_enabled: s.digest_enabled,
      digest_hour: s.digest_hour,
      matches_enabled: s.matches_enabled,
      match_min_score: s.match_min_score,
      closing_enabled: s.closing_enabled,
      ...(s.interviews_enabled === undefined
        ? {}
        : { interviews_enabled: s.interviews_enabled, interview_lead_minutes: s.interview_lead_minutes ?? 60 }),
      ...(s.changes_enabled === undefined ? {} : { changes_enabled: s.changes_enabled }),
      email_enabled: s.email_enabled,
      ntfy_enabled: s.ntfy_enabled,
      webhook_enabled: s.webhook_enabled,
      webhook_kind: s.webhook_kind,
    } as Omit<NotifyInput, "email_to" | "ntfy_url" | "ntfy_token" | "webhook_url" | "smtp">,
    email_to: s.email_to,
    ntfy_url: s.ntfy_url,
    smtp: blankSmtp(s),
    smtpMode: (s.email_server === "own" || !s.server_smtp ? "own" : "server") as "server" | "own",
  };
}

function NotifyForm({ initial }: { initial: NotifySettings }) {
  const m = useNotifyMutations();
  const start = toForm(initial);
  // Addresses here work like passwords for whoever reads them, so no copy is kept in the browser.
  const draft = useDraft(null, start);
  const { form, smtp, smtpMode } = draft.value;
  const [secrets, setSecrets] = useState(NO_SECRETS);
  const [removed, setRemoved] = useState<Secret[]>([]);
  const secretsChanged = Object.values(secrets).some(Boolean) || removed.length > 0;
  const forgetSecrets = () => {
    setSecrets(NO_SECRETS);
    setRemoved([]);
  };
  const { release } = useUnsaved(secretsChanged, forgetSecrets);
  // Every change needs a save before a test, or the test would use the old settings.
  const unsaved = draft.dirty || secretsChanged;
  const [saved, setSaved] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{
    channel: Channel;
    what: "test" | "digest";
    ok: boolean;
    error: string | null;
  } | null>(null);
  const [portText, setPortText] = useState(String(smtp.port));

  const change = (patch: Partial<typeof draft.value>) => {
    setSaved(false);
    draft.set((cur) => ({ ...cur, ...patch }));
  };
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => change({ form: { ...form, [k]: v } });
  const { set: setDraft } = draft;
  const setZone = useCallback(
    (timezone: string) => {
      setSaved(false);
      setDraft((cur) => ({ ...cur, form: { ...cur.form, timezone } }));
    },
    [setDraft],
  );
  const editSmtp = (patch: Partial<SmtpForm>) => change({ smtp: { ...smtp, ...patch } });
  const editSecret = (k: keyof typeof secrets, v: string) => {
    setSaved(false);
    setSecrets((cur) => ({ ...cur, [k]: v }));
    setRemoved((cur) => cur.filter((r) => r !== k));
  };
  const removeSecret = (k: Secret) => {
    setSaved(false);
    setSecrets((cur) => ({ ...cur, [k]: "" }));
    setRemoved((cur) => [...cur, k]);
  };
  const kindHint = WEBHOOK_KINDS.find((k) => k.value === form.webhook_kind)?.hint;
  const noChannel = !form.email_enabled && !form.ntfy_enabled && !form.webhook_enabled;
  const hadOwn = initial.email_server === "own";
  const preset = SMTP_PRESETS.find((p) => p.host === smtp.host.trim().toLowerCase());

  async function submit(e: FormEvent) {
    e.preventDefault();
    const { email_to, ntfy_url } = draft.value;
    const edits = {
      ...(email_to !== start.email_to ? { email_to } : {}),
      ...(ntfy_url !== start.ntfy_url ? { ntfy_url } : {}),
      ntfy_token: secrets.ntfy_token,
      webhook_url: secrets.webhook_url,
    };
    const body: NotifyInput = toInput(form, edits, removed);
    const smtpDirty = JSON.stringify(smtp) !== JSON.stringify(start.smtp) || Boolean(secrets.smtp_password);
    const server = smtpInput(smtpMode, smtp, secrets.smtp_password, hadOwn, smtpDirty);
    if (server) body.smtp = server;
    try {
      const out = toForm(await m.save.mutateAsync(body));
      release();
      forgetSecrets();
      draft.done(out);
      draft.set(out);
      setPortText(String(out.smtp.port));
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
                value={draft.value.email_to}
                onChange={(e) => change({ email_to: e.target.value })}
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
                  onChange={(mode) => change({ smtpMode: mode })}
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
                      value={secrets.smtp_password}
                      onChange={(e) => editSecret("smtp_password", e.target.value)}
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
                value={draft.value.ntfy_url}
                onChange={(e) => change({ ntfy_url: e.target.value })}
              />
              <Field
                label="Access token (optional)"
                type="password"
                autoComplete="off"
                hint="An ntfy access token (tk_...), or username:password."
                placeholder={initial.has_ntfy_token ? "Saved. Type to replace it." : ""}
                value={secrets.ntfy_token}
                onChange={(e) => editSecret("ntfy_token", e.target.value)}
              />
              <RemoveSaved
                what="token"
                saved={initial.has_ntfy_token}
                removed={removed.includes("ntfy_token")}
                onRemove={() => removeSecret("ntfy_token")}
                onKeep={() => editSecret("ntfy_token", "")}
              />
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
                value={secrets.webhook_url}
                onChange={(e) => editSecret("webhook_url", e.target.value)}
              />
              <RemoveSaved
                what="address"
                saved={Boolean(initial.webhook_hint)}
                removed={removed.includes("webhook_url")}
                onRemove={() => removeSecret("webhook_url")}
                onKeep={() => editSecret("webhook_url", "")}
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
            <TimeZone value={form.timezone} onPick={setZone} />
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
        {form.changes_enabled === undefined ? null : (
          <Switch
            label="Changes to jobs you follow"
            hint="The digest lists jobs that reopened, added pay, or moved their closing date"
            checked={form.changes_enabled}
            onChange={(on) => set("changes_enabled", on)}
          />
        )}
        {form.interviews_enabled === undefined ? null : (
          <>
            <Switch
              label="Interviews and timed reminders"
              hint="An alert before anything on your agenda that has a time"
              checked={form.interviews_enabled}
              onChange={(on) => set("interviews_enabled", on)}
            />
            {form.interviews_enabled ? (
              <div className="narrow">
                <SelectField
                  label="Alert me"
                  value={String(form.interview_lead_minutes ?? 60)}
                  options={leadOptions(form.interview_lead_minutes ?? 60)}
                  onChange={(e) => set("interview_lead_minutes", Number(e.target.value))}
                />
              </div>
            ) : null}
          </>
        )}
      </SettingRow>

      {m.save.error ? <Notice>{errorMessage(m.save.error)}</Notice> : null}
      {(form.digest_enabled || form.matches_enabled || form.closing_enabled) && noChannel ? (
        <p className="muted">Turn on at least one place to send to.</p>
      ) : null}
      <SaveBar
        dirty={unsaved}
        busy={m.save.isPending}
        disabled={initial.demo && !noChannel}
        label="Save notifications"
        saved={saved ? "Saved." : null}
        onDiscard={() => {
          draft.reset();
          forgetSecrets();
          setPortText(String(start.smtp.port));
        }}
      />
    </form>
  );
}

/** Emptying a box keeps what's saved, so removing it is its own button. */
function RemoveSaved({
  what,
  saved,
  removed,
  onRemove,
  onKeep,
}: {
  what: string;
  saved: boolean;
  removed: boolean;
  onRemove: () => void;
  onKeep: () => void;
}) {
  if (!saved) return null;
  return removed ? (
    <p className="muted small" role="status">
      The saved {what} is removed when you save.{" "}
      <button type="button" className="link-btn" onClick={onKeep}>
        Keep it
      </button>
    </p>
  ) : (
    <div>
      <button type="button" className="link-btn" onClick={onRemove}>
        Remove saved {what}
      </button>
    </div>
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
