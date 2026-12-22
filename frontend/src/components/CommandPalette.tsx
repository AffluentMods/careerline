// SPDX-License-Identifier: Apache-2.0
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { usePostings } from "../lib/discovery";
import { localToday, STAGE_LABEL, useAgenda, useApplications, useContacts } from "../lib/tracker";
import { CloseIcon, SearchIcon } from "./icons";

interface PaletteItem {
  id: string;
  label: string;
  sub?: string;
  group: string;
  to: string;
  keywords?: string;
}

const STATIC_ITEMS: PaletteItem[] = [
  { id: "today", label: "Today", group: "Workspace", to: "/", keywords: "home overview dashboard" },
  { id: "jobs-matches", label: "Jobs: Matches", group: "Workspace", to: "/jobs/matches", keywords: "postings feed" },
  { id: "jobs-saved", label: "Jobs: Saved", group: "Workspace", to: "/jobs/saved" },
  { id: "jobs-sources", label: "Search setup: Sources", group: "Workspace", to: "/jobs/sources", keywords: "feeds alerts imap workday" },
  { id: "jobs-filters", label: "Search setup: Filters", group: "Workspace", to: "/jobs/filters", keywords: "pay remote location" },
  { id: "jobs-employers", label: "Search setup: Employer scoring", group: "Workspace", to: "/jobs/employers", keywords: "scoring weights" },
  { id: "tracker-board", label: "Tracker: Board", group: "Workspace", to: "/tracker/board", keywords: "kanban pipeline applications" },
  { id: "tracker-list", label: "Tracker: List", group: "Workspace", to: "/tracker/list", keywords: "table applications" },
  { id: "tracker-agenda", label: "Tracker: Agenda", group: "Workspace", to: "/tracker/agenda", keywords: "reminders follow ups due" },
  { id: "tracker-contacts", label: "Tracker: Contacts", group: "Workspace", to: "/tracker/contacts", keywords: "recruiters people" },
  { id: "tracker-offers", label: "Tracker: Offers", group: "Workspace", to: "/tracker/offers", keywords: "compare compensation" },
  { id: "vault-exp", label: "Career Vault: Experience", group: "Career", to: "/vault/experience", keywords: "roles achievements" },
  { id: "vault-profile", label: "Career Vault: Profile", group: "Career", to: "/vault/profile", keywords: "contact summary" },
  { id: "vault-projects", label: "Career Vault: Projects", group: "Career", to: "/vault/projects" },
  { id: "vault-skills", label: "Career Vault: Skills", group: "Career", to: "/vault/skills" },
  { id: "vault-stories", label: "Career Vault: Stories", group: "Career", to: "/vault/stories", keywords: "interview behavioral star" },
  { id: "vault-imports", label: "Career Vault: Import a resume", group: "Career", to: "/vault/imports", keywords: "pdf docx upload" },
  { id: "materials", label: "Materials", group: "Career", to: "/materials", keywords: "resume cover letter export" },
  { id: "interview", label: "Interview prep", group: "Career", to: "/interview", keywords: "questions mock" },
  { id: "assistant", label: "Assistant", group: "Tools", to: "/assistant", keywords: "ai chat" },
  { id: "insights", label: "Insights", group: "Tools", to: "/insights", keywords: "analytics funnel charts" },
  { id: "guide", label: "Guide", group: "Tools", to: "/guide", keywords: "help walkthrough" },
  { id: "settings-security", label: "Settings: Security", group: "Settings", to: "/settings/security", keywords: "mfa totp sessions password" },
  { id: "settings-ai", label: "Settings: AI", group: "Settings", to: "/settings/ai", keywords: "claude openai ollama budget" },
  { id: "settings-notify", label: "Settings: Notifications", group: "Settings", to: "/settings/notifications", keywords: "email webhook discord" },
  { id: "settings-data", label: "Settings: Data and backups", group: "Settings", to: "/settings/data", keywords: "export restore" },
  { id: "settings-api", label: "Settings: API access", group: "Settings", to: "/settings/api", keywords: "mcp key token" },
];

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return <CommandPaletteBody onClose={onClose} />;
}

function CommandPaletteBody({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  const apps = useApplications();
  const postings = usePostings("matches");
  const contacts = useContacts();
  const agenda = useAgenda(localToday(), 60);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return STATIC_ITEMS;

    const results: PaletteItem[] = [];

    for (const a of apps.data ?? []) {
      if (`${a.title} ${a.company} ${a.location} ${STAGE_LABEL[a.stage]}`.toLowerCase().includes(q)) {
        results.push({
          id: `app-${a.id}`,
          label: a.title,
          sub: [a.company, STAGE_LABEL[a.stage]].filter(Boolean).join(" · "),
          group: "Applications",
          to: `/tracker/applications/${a.id}`,
        });
      }
    }

    for (const p of postings.data?.items ?? []) {
      if (`${p.title} ${p.company} ${p.location}`.toLowerCase().includes(q)) {
        results.push({
          id: `job-${p.id}`,
          label: p.title,
          sub: [p.company, p.score ? `Fit ${p.score.score}` : ""].filter(Boolean).join(" · "),
          group: "Jobs",
          to: `/jobs/postings/${p.id}`,
        });
      }
    }

    for (const r of agenda.data ?? []) {
      if (`${r.title} ${r.company} ${r.application_title}`.toLowerCase().includes(q)) {
        results.push({
          id: `rem-${r.source}-${r.id}`,
          label: r.title,
          sub: [r.company, r.due_on].filter(Boolean).join(" · "),
          group: "Reminders",
          to: r.application_id ? `/tracker/applications/${r.application_id}` : "/tracker/agenda",
        });
      }
    }

    for (const c of contacts.data ?? []) {
      if (`${c.name} ${c.company} ${c.title}`.toLowerCase().includes(q)) {
        results.push({
          id: `con-${c.id}`,
          label: c.name,
          sub: [c.title, c.company].filter(Boolean).join(", "),
          group: "Contacts",
          to: "/tracker/contacts",
        });
      }
    }

    for (const item of STATIC_ITEMS) {
      if (`${item.label} ${item.group} ${item.keywords ?? ""}`.toLowerCase().includes(q)) {
        results.push(item);
      }
    }

    return results.slice(0, 24);
  }, [query, apps.data, postings.data, agenda.data, contacts.data]);

  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();
    return () => prev?.focus();
  }, []);

  const safeIndex = Math.min(activeIndex, Math.max(0, matches.length - 1));

  function go(item: PaletteItem) {
    navigate(item.to);
    onClose();
  }

  return (
    <div
      className="palette-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Search"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="palette">
        <div className="palette-input-row">
          <SearchIcon />
          <input
            ref={inputRef}
            type="text"
            className="palette-input"
            placeholder="Search jobs, applications, contacts, or screens..."
            aria-label="Search or jump to"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((i) => (matches.length ? (i + 1) % matches.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((i) => (matches.length ? (i - 1 + matches.length) % matches.length : 0));
              } else if (e.key === "Enter" && matches[safeIndex]) {
                e.preventDefault();
                go(matches[safeIndex]);
              }
            }}
          />
          <button type="button" className="icon-btn" aria-label="Close search" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <ul className="palette-list" role="listbox">
          {matches.length === 0 ? (
            <li className="palette-empty muted small">No matching results.</li>
          ) : (
            matches.map((item, idx) => (
              <li key={item.id} role="option" aria-selected={idx === safeIndex}>
                <button
                  type="button"
                  className={`palette-item${idx === safeIndex ? " is-active" : ""}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => go(item)}
                >
                  <span>
                    {item.label}
                    {item.sub ? <span className="muted small"> · {item.sub}</span> : null}
                  </span>
                  <span className="palette-group">{idx === safeIndex ? "Press Enter to open" : item.group}</span>
                </button>
              </li>
            ))
          )}
        </ul>
      </div>
    </div>
  );
}
