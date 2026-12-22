// SPDX-License-Identifier: Apache-2.0
import type { ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { PlusIcon } from "./icons";
import { Button } from "./ui";

/**
 * The top of a page: a title, one sentence, and at most one main action.
 * `inBar` marks a title the phone's top bar already shows, so it isn't drawn twice there.
 */
export function PageHead({
  title,
  sub,
  actions,
  back,
  inBar,
}: {
  title: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  back?: { to: string; label: string };
  inBar?: boolean;
}) {
  return (
    <>
      {back ? (
        <Link to={back.to} className="back-link">
          {back.label}
        </Link>
      ) : null}
      <header className="page-head">
        <div className="grow">
          <h1 className={inBar ? "in-bar" : undefined}>{title}</h1>
          {sub ? <p className="muted">{sub}</p> : null}
        </div>
        {actions ? <div className="page-actions">{actions}</div> : null}
      </header>
    </>
  );
}

export interface SectionTab {
  to: string;
  label: string;
  count?: number;
}

/** The sections of a page as one menu. Only shown on a phone. */
export function SectionMenu({ label, value, tabs }: { label: string; value: string; tabs: SectionTab[] }) {
  const navigate = useNavigate();
  return (
    <select
      className="section-menu"
      aria-label={`${label} menu`}
      value={value}
      onChange={(e) => navigate(e.target.value)}
    >
      {tabs.map((t) => (
        <option key={t.to} value={t.to}>
          {t.count ? `${t.label}, ${t.count}` : t.label}
        </option>
      ))}
    </select>
  );
}

/** Tabs on a computer, one menu on a phone, where a row of tabs doesn't fit. */
export function SectionTabs({ label, tabs, end }: { label: string; tabs: SectionTab[]; end?: ReactNode }) {
  const { pathname } = useLocation();
  const current = tabs.find((t) => pathname === t.to || pathname.startsWith(`${t.to}/`));
  return (
    <>
      <div className="tabs">
        <nav aria-label={label}>
          {tabs.map((t) => (
            <NavLink key={t.to} to={t.to} className="tab">
              {t.label}
              {t.count ? <span className="tab-count">{t.count}</span> : null}
            </NavLink>
          ))}
        </nav>
        {end}
      </div>
      <SectionMenu label={label} value={current?.to ?? ""} tabs={tabs} />
    </>
  );
}

/** "Add a job" on a computer, "Add" on a phone. The full name is always what's read out. */
export function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button onClick={onClick} aria-label={label} className="add-btn">
      <PlusIcon />
      <span className="wide-only">{label}</span>
      <span className="phone-only">Add</span>
    </Button>
  );
}
