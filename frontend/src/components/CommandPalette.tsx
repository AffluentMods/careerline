// SPDX-License-Identifier: Apache-2.0
import { Fragment, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { useNavigate } from "react-router-dom";
import { usePostings } from "../lib/discovery";
import { formatDue, localToday, STAGE_LABEL, useAgenda, useApplications, useContacts } from "../lib/tracker";
import {
  BoardIcon,
  BriefcaseIcon,
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  MailIcon,
  MicIcon,
  PlusIcon,
  SearchIcon,
} from "./icons";

interface PaletteItem {
  id: string;
  label: string;
  sub?: string;
  icon: ComponentType;
  group: string;
  to: string;
  keywords?: string;
}

const SCREENS: PaletteItem[] = [
  { id: "today", label: "Today", to: "/", keywords: "home overview dashboard" },
  { id: "jobs-matches", label: "Jobs: Matches", to: "/jobs/matches", keywords: "postings feed" },
  { id: "jobs-saved", label: "Jobs: Saved", to: "/jobs/saved" },
  { id: "jobs-sources", label: "Search setup: Sources", to: "/jobs/sources", keywords: "feeds alerts imap workday" },
  { id: "jobs-filters", label: "Search setup: Filters", to: "/jobs/filters", keywords: "pay remote location" },
  { id: "jobs-employers", label: "Search setup: Employer scoring", to: "/jobs/employers", keywords: "scoring weights" },
  { id: "tracker-board", label: "Tracker: Board", to: "/tracker/board", keywords: "kanban pipeline applications" },
  { id: "tracker-list", label: "Tracker: List", to: "/tracker/list", keywords: "table applications" },
  { id: "tracker-agenda", label: "Tracker: Agenda", to: "/tracker/agenda", keywords: "reminders follow ups due" },
  { id: "tracker-contacts", label: "Tracker: Contacts", to: "/tracker/contacts", keywords: "recruiters people" },
  { id: "tracker-offers", label: "Tracker: Offers", to: "/tracker/offers", keywords: "compare compensation" },
  { id: "vault-exp", label: "Career Vault: Experience", to: "/vault/experience", keywords: "roles achievements" },
  { id: "vault-profile", label: "Career Vault: Profile", to: "/vault/profile", keywords: "contact summary" },
  { id: "vault-projects", label: "Career Vault: Projects", to: "/vault/projects" },
  { id: "vault-skills", label: "Career Vault: Skills", to: "/vault/skills" },
  { id: "vault-stories", label: "Career Vault: Stories", to: "/vault/stories", keywords: "interview behavioral star" },
  { id: "vault-imports", label: "Career Vault: Import a resume", to: "/vault/imports", keywords: "pdf docx upload" },
  { id: "materials", label: "Materials", to: "/materials", keywords: "resume cover letter export" },
  { id: "interview", label: "Interview prep", to: "/interview", keywords: "questions mock practice" },
  { id: "assistant", label: "Assistant", to: "/assistant", keywords: "ai chat" },
  { id: "insights", label: "Insights", to: "/insights", keywords: "analytics funnel charts" },
  { id: "guide", label: "Guide", to: "/guide", keywords: "help walkthrough" },
  { id: "settings-security", label: "Settings: Security", to: "/settings/security", keywords: "mfa totp sessions password" },
  { id: "settings-ai", label: "Settings: AI", to: "/settings/ai", keywords: "claude openai ollama budget" },
  { id: "settings-notify", label: "Settings: Notifications", to: "/settings/notifications", keywords: "email webhook discord" },
  { id: "settings-data", label: "Settings: Data and backups", to: "/settings/data", keywords: "export restore" },
  { id: "settings-api", label: "Settings: API access", to: "/settings/api", keywords: "mcp key token" },
].map((item) => ({ ...item, group: "Go to", icon: ChevronRightIcon }));

const ACTIONS: PaletteItem[] = [
  { id: "do-job", label: "Add a job", to: "/jobs/matches?add=1", keywords: "new posting paste link" },
  { id: "do-app", label: "Add an application", to: "/tracker/board?add=1", keywords: "new track" },
  { id: "do-reminder", label: "Add a reminder", to: "/tracker/agenda?add=1", keywords: "new task due" },
  { id: "do-role", label: "Add a role to your vault", to: "/vault/experience?add=1", keywords: "new fact experience" },
].map((item) => ({ ...item, group: "Do something", icon: PlusIcon }));

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return <CommandPaletteBody onClose={onClose} />;
}

function CommandPaletteBody({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const navigate = useNavigate();

  const apps = useApplications();
  const postings = usePostings("matches");
  const contacts = useContacts();
  const agenda = useAgenda(localToday(), 60);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [...ACTIONS, ...SCREENS];
    const has = (...parts: string[]) => parts.join(" ").toLowerCase().includes(q);

    const found = (apps.data ?? []).filter((a) => has(a.title, a.company, a.location, STAGE_LABEL[a.stage]));
    const results: PaletteItem[] = found.map((a) => ({
      id: `app-${a.id}`,
      label: a.title,
      sub: [a.company, STAGE_LABEL[a.stage].toLowerCase()].filter(Boolean).join(", "),
      icon: BoardIcon,
      group: "Applications",
      to: `/tracker/applications/${a.id}`,
    }));
    for (const p of postings.data?.items ?? []) {
      if (!has(p.title, p.company, p.location)) continue;
      results.push({
        id: `job-${p.id}`,
        label: p.title,
        sub: [p.company, p.score ? `fit ${p.score.score}` : ""].filter(Boolean).join(", "),
        icon: BriefcaseIcon,
        group: "Jobs",
        to: `/jobs/postings/${p.id}`,
      });
    }
    for (const r of agenda.data ?? []) {
      if (!has(r.title, r.company, r.application_title)) continue;
      results.push({
        id: `rem-${r.source}-${r.id}`,
        label: r.title,
        sub: formatDue(r),
        icon: CheckIcon,
        group: "Reminders",
        to: r.application_id ? `/tracker/applications/${r.application_id}` : "/tracker/agenda",
      });
    }
    for (const c of contacts.data ?? []) {
      if (!has(c.name, c.company, c.title)) continue;
      results.push({
        id: `con-${c.id}`,
        label: c.name,
        sub: [c.title, c.company].filter(Boolean).join(", "),
        icon: MailIcon,
        group: "Contacts",
        to: "/tracker/contacts",
      });
    }
    const top = found[0];
    if (top) {
      results.push(
        {
          id: "do-note",
          label: `Add a note to ${top.title}`,
          icon: PlusIcon,
          group: "Do something",
          to: `/tracker/applications/${top.id}?add=note`,
        },
        {
          id: "do-prep",
          label: `Prepare interview questions for ${top.company || top.title}`,
          icon: MicIcon,
          group: "Do something",
          to: `/tracker/applications/${top.id}#for-this-job`,
        },
      );
    }
    for (const item of [...ACTIONS, ...SCREENS]) {
      if (has(item.label, item.keywords ?? "")) results.push(item);
    }
    return results.slice(0, 24);
  }, [query, apps.data, postings.data, agenda.data, contacts.data]);

  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();
    return () => prev?.focus();
  }, []);

  const safeIndex = Math.min(activeIndex, Math.max(0, matches.length - 1));

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [safeIndex]);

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
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-results"
            aria-activedescendant={matches[safeIndex] ? `palette-${matches[safeIndex].id}` : undefined}
            placeholder="Search jobs, applications, people or screens"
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
        <ul id="palette-results" className="palette-list" role="listbox" aria-label="Results" ref={listRef}>
          {matches.length === 0 ? (
            <li className="palette-empty">Nothing matches &ldquo;{query.trim()}&rdquo;.</li>
          ) : (
            matches.map((item, idx) => (
              <Fragment key={item.id}>
                {matches[idx - 1]?.group !== item.group ? (
                  <li role="presentation" className="palette-group">
                    {item.group}
                  </li>
                ) : null}
                <li
                  id={`palette-${item.id}`}
                  role="option"
                  aria-selected={idx === safeIndex}
                  className={`palette-item${idx === safeIndex ? " is-active" : ""}`}
                  onMouseMove={() => setActiveIndex(idx)}
                  onClick={() => go(item)}
                >
                  <item.icon />
                  <span className="grow">
                    <span className="palette-label">{item.label}</span>{" "}
                    {item.sub ? <span className="muted">{item.sub}</span> : null}
                  </span>
                  {idx === safeIndex ? <span className="small wide-only">Press Enter to open</span> : null}
                </li>
              </Fragment>
            ))
          )}
        </ul>
      </div>
    </div>
  );
}
