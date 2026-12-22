// SPDX-License-Identifier: Apache-2.0
import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { SectionMenu } from "../../components/PageHead";
import { useAiSettings, type AiProvider } from "../../lib/ai";
import { useApiKeys } from "../../lib/apiAccess";
import { useMe } from "../../lib/auth";
import { useBackups, type BackupStatus } from "../../lib/data";
import { useNotifySettings, type NotifySettings } from "../../lib/notify";
import { formatAgo } from "../../lib/tracker";

export const PROVIDER_NAME: Record<AiProvider, string> = {
  none: "None",
  anthropic: "Claude, from Anthropic",
  openai: "OpenAI or a compatible service",
  ollama: "Ollama",
};

export function notifyState(s: NotifySettings): string {
  if (s.demo) return "Off in demo mode";
  const on = [s.email_enabled && "email", s.ntfy_enabled && "phone", s.webhook_enabled && "chat"].filter(Boolean);
  return on.length ? `Sent by ${on.join(" and ")}` : "Off";
}

export function backupState(b: BackupStatus): string {
  if (!b.enabled) return "Backups are off";
  if (b.last_job_status === "failed") return "The last backup failed";
  if (b.copy_error) return "The second copy failed";
  if (b.stale) return "No recent backup";
  const newest = b.last_success_at ?? b.files.map((f) => f.created_at).sort().at(-1);
  return newest ? `Backed up ${formatAgo(newest)}` : "No backups yet";
}

/** The five settings pages, each with what it's set to now. */
function useSections() {
  const me = useMe();
  const owner = Boolean(me.data?.is_owner);
  const ai = useAiSettings();
  const notify = useNotifySettings();
  const backups = useBackups(owner);
  const keys = useApiKeys();
  const count = keys.data?.length ?? 0;
  return [
    {
      to: "/settings/security",
      label: "Security",
      state: me.data ? `Two-step sign-in is ${me.data.mfa_enabled ? "on" : "off"}` : "",
    },
    {
      to: "/settings/ai",
      label: "AI",
      state: ai.data ? (ai.data.provider === "none" ? "Off" : PROVIDER_NAME[ai.data.provider]) : "",
    },
    { to: "/settings/notifications", label: "Notifications", state: notify.data ? notifyState(notify.data) : "" },
    {
      to: "/settings/data",
      label: "Data and backups",
      state: backups.data ? backupState(backups.data) : owner ? "" : "Export and import",
    },
    {
      to: "/settings/api",
      label: "API access",
      state: keys.data ? (count ? `${count} key${count === 1 ? "" : "s"}` : "No keys") : "",
    },
  ];
}

export function SettingsLayout({ at, sub, children }: { at: string; sub: ReactNode; children: ReactNode }) {
  const sections = useSections();
  const to = `/settings/${at}`;
  const title = sections.find((s) => s.to === to)?.label;
  return (
    <div className="page">
      <div className="split settings">
        <div className="split-side settings-side">
          <h1>Settings</h1>
          <nav className="idx" aria-label="Settings sections">
            {sections.map((s) => (
              <NavLink key={s.to} to={s.to}>
                {s.label}
                <span className="small">{s.state}</span>
              </NavLink>
            ))}
          </nav>
          <SectionMenu label="Settings sections" value={to} tabs={sections} />
        </div>
        <div className="split-main settings-main">
          <h2>{title}</h2>
          <p className="muted prose">{sub}</p>
          {children}
        </div>
      </div>
    </div>
  );
}
