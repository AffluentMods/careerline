// SPDX-License-Identifier: Apache-2.0
/** Notification settings. Mirrors backend/careerline/notify/routes.py. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

export type Channel = "email" | "ntfy" | "webhook";
export type WebhookKind = "discord" | "slack" | "generic";

export type SmtpSecurity = "starttls" | "tls" | "none";

/** Your own mail server (Gmail, Outlook, Fastmail...). The password is never sent back. */
export interface SmtpSettings {
  host: string;
  port: number;
  security: SmtpSecurity;
  username: string;
  from_address: string;
  has_password: boolean;
}

export interface SmtpInput {
  host: string;
  port: number;
  security: SmtpSecurity;
  username: string;
  /** undefined keeps the saved password, "" removes it. */
  password?: string;
  from_address: string;
}

export const SMTP_PRESETS: { label: string; host: string; port: number; security: SmtpSecurity; help: string }[] = [
  {
    label: "Gmail",
    host: "smtp.gmail.com",
    port: 587,
    security: "starttls",
    help: "https://myaccount.google.com/apppasswords",
  },
  {
    label: "Outlook.com",
    host: "smtp-mail.outlook.com",
    port: 587,
    security: "starttls",
    help: "https://account.live.com/proofs/AppPassword",
  },
  { label: "Fastmail", host: "smtp.fastmail.com", port: 465, security: "tls", help: "https://www.fastmail.help/hc/en-us/articles/360058752854" },
];

export interface NotifySettings {
  timezone: string;
  digest_enabled: boolean;
  digest_hour: number;
  matches_enabled: boolean;
  match_min_score: number;
  closing_enabled: boolean;
  interviews_enabled?: boolean;
  interview_lead_minutes?: number;
  changes_enabled?: boolean;
  email_enabled: boolean;
  email_to: string;
  email_available: boolean;
  /** Which mail server email uses: your own, the server's, or none yet. */
  email_server: "own" | "server" | "none";
  /** The server owner has set up a mail server everyone can use. */
  server_smtp: boolean;
  smtp: SmtpSettings | null;
  ntfy_enabled: boolean;
  ntfy_url: string;
  has_ntfy_token: boolean;
  webhook_enabled: boolean;
  webhook_kind: WebhookKind;
  webhook_hint: string;
  private_targets_allowed: boolean;
  demo: boolean;
}

/** What the form sends. Secret fields: undefined keeps what's stored, "" removes it. */
export interface NotifyInput {
  timezone: string;
  digest_enabled: boolean;
  digest_hour: number;
  matches_enabled: boolean;
  match_min_score: number;
  closing_enabled: boolean;
  interviews_enabled?: boolean;
  interview_lead_minutes?: number;
  changes_enabled?: boolean;
  email_enabled: boolean;
  email_to?: string;
  ntfy_enabled: boolean;
  ntfy_url?: string;
  ntfy_token?: string;
  webhook_enabled: boolean;
  webhook_kind: WebhookKind;
  webhook_url?: string;
  /** undefined keeps the saved mail server; host "" removes it. */
  smtp?: SmtpInput;
}

export interface LogEntry {
  id: string;
  kind: "digest" | "matches" | "closing" | "interview" | "alert" | "test";
  channel: Channel;
  ok: boolean;
  title: string;
  detail: string;
  created_at: string;
}

export const WEBHOOK_KINDS: { value: WebhookKind; label: string; hint: string }[] = [
  { value: "discord", label: "Discord", hint: "Server settings, Integrations, Webhooks, Copy webhook URL." },
  { value: "slack", label: "Slack", hint: "An Incoming Webhook URL from your Slack app." },
  { value: "generic", label: "Other (JSON)", hint: "Any URL that accepts a JSON POST." },
];

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function hourLabel(h: number): string {
  return new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/**
 * Build the request: only send secret fields the user actually changed. Saved secrets are never shown,
 * so an empty box means "leave it as it is". Removing one is its own button, listed in `removed`.
 */
export function toInput(
  form: Omit<NotifyInput, "email_to" | "ntfy_url" | "ntfy_token" | "webhook_url" | "smtp">,
  edits: { email_to?: string; ntfy_url?: string; ntfy_token?: string; webhook_url?: string },
  removed: ("ntfy_token" | "webhook_url")[] = [],
): NotifyInput {
  const out: NotifyInput = { ...form };
  for (const key of ["email_to", "ntfy_url", "ntfy_token", "webhook_url"] as const) {
    const v = edits[key];
    if (v === undefined) continue;
    const secret = key === "ntfy_token" || key === "webhook_url";
    if (v.trim() || !secret) out[key] = v.trim();
  }
  for (const key of removed) out[key] = "";
  return out;
}

export const notifyKeys = { settings: ["notify", "settings"] as const, log: ["notify", "log"] as const };

export function useNotifySettings() {
  return useQuery({ queryKey: notifyKeys.settings, queryFn: () => api<NotifySettings>("/notifications/settings") });
}

export function useNotifyLog() {
  return useQuery({ queryKey: notifyKeys.log, queryFn: () => api<LogEntry[]>("/notifications/log") });
}

export function useNotifyMutations() {
  const qc = useQueryClient();
  return {
    save: useMutation({
      mutationFn: (body: NotifyInput) => api<NotifySettings>("/notifications/settings", { method: "PUT", body }),
      onSuccess: (s) => qc.setQueryData(notifyKeys.settings, s),
    }),
    test: useMutation({
      mutationFn: ({ channel, what }: { channel: Channel; what: "test" | "digest" }) =>
        api<{ ok: boolean; error: string | null }>(what === "digest" ? "/notifications/digest-now" : "/notifications/test", {
          method: "POST",
          body: { channel },
        }),
      onSettled: () => qc.invalidateQueries({ queryKey: notifyKeys.log }),
    }),
  };
}
