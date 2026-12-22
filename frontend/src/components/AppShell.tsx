// SPDX-License-Identifier: Apache-2.0
import { Suspense, useEffect, useRef, useState, type ComponentType } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import type { User } from "../lib/api";
import { useAuthStatus, useSignOut } from "../lib/auth";
import { usePostings } from "../lib/discovery";
import { useFocusTrap } from "../lib/focus";
import { greeting } from "../lib/greeting";
import { useTheme, type ThemeChoice } from "../lib/theme";
import { localToday, useTrackerSummary } from "../lib/tracker";
import { leaveSafely } from "../lib/unsaved";
import { useSummary } from "../lib/vault";
import { CommandPalette } from "./CommandPalette";
import { ErrorBoundary } from "./ErrorBoundary";
import {
  BoardIcon,
  BriefcaseIcon,
  ChartIcon,
  ChatIcon,
  ChevronDownIcon,
  CloseIcon,
  DocIcon,
  GearIcon,
  GuideIcon,
  HomeIcon,
  LogoutIcon,
  MicIcon,
  MonitorIcon,
  MoonIcon,
  MoreIcon,
  SearchIcon,
  SunIcon,
  VaultIcon,
} from "./icons";
import { FullPageLoader, Logo } from "./ui";

interface NavItem {
  to: string;
  label: string;
  icon: ComponentType;
  end?: boolean;
}

const PRIMARY_GROUPS: NavItem[][] = [
  [
    { to: "/", label: "Today", icon: HomeIcon, end: true },
    { to: "/jobs", label: "Jobs", icon: BriefcaseIcon },
    { to: "/tracker", label: "Tracker", icon: BoardIcon },
  ],
  [
    { to: "/vault", label: "Career Vault", icon: VaultIcon },
    { to: "/materials", label: "Materials", icon: DocIcon },
    { to: "/interview", label: "Interview prep", icon: MicIcon },
  ],
  [
    { to: "/assistant", label: "Assistant", icon: ChatIcon },
    { to: "/insights", label: "Insights", icon: ChartIcon },
  ],
];

const PHONE_TABS: NavItem[] = [
  { to: "/", label: "Today", icon: HomeIcon, end: true },
  { to: "/jobs", label: "Jobs", icon: BriefcaseIcon },
  { to: "/tracker", label: "Tracker", icon: BoardIcon },
  { to: "/vault", label: "Vault", icon: VaultIcon },
];

const MORE_ITEMS: NavItem[] = [
  { to: "/materials", label: "Materials", icon: DocIcon },
  { to: "/interview", label: "Interview prep", icon: MicIcon },
  { to: "/assistant", label: "Assistant", icon: ChatIcon },
  { to: "/insights", label: "Insights", icon: ChartIcon },
  { to: "/guide", label: "Guide", icon: GuideIcon },
  { to: "/settings", label: "Settings", icon: GearIcon },
];

const THEMES: { value: ThemeChoice; label: string; icon: ComponentType }[] = [
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
  { value: "system", label: "System", icon: MonitorIcon },
];

function pageTitle(pathname: string): string {
  if (pathname === "/") return "Today";
  if (pathname.startsWith("/jobs")) return "Jobs";
  if (pathname.startsWith("/tracker")) return "Tracker";
  if (pathname.startsWith("/vault")) return "Career Vault";
  if (pathname.startsWith("/materials")) return "Materials";
  if (pathname.startsWith("/interview")) return "Interview prep";
  if (pathname.startsWith("/assistant")) return "Assistant";
  if (pathname.startsWith("/insights")) return "Insights";
  if (pathname.startsWith("/guide")) return "Guide";
  if (pathname.startsWith("/settings")) return "Settings";
  return "CareerLine";
}

export function AppShell({ user }: { user: User }) {
  const location = useLocation();
  const [moreOn, setMoreOn] = useState<string | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const moreOpen = moreOn === location.pathname;
  const setMoreOpen = (next: boolean) => setMoreOn(next ? location.pathname : null);

  const [theme, setTheme] = useTheme();
  const endSession = useSignOut();
  const signOut = () => leaveSafely(() => void endSession());
  // Two-step sign-in needs a password, so accounts without one aren't nagged.
  const twoStepOff = !user.mfa_enabled && user.has_password;
  const demo = Boolean(useAuthStatus().data?.demo);
  const summary = useSummary();
  const review = summary.data?.needs_review ?? 0;
  const tracker = useTrackerSummary(localToday());
  const due = (tracker.data?.overdue ?? 0) + (tracker.data?.due_today ?? 0);
  const matches = usePostings("matches");
  const matchCount = matches.data?.counts.matches ?? 0;

  const counts: Record<string, { n: number; label: string }> = {
    "/jobs": { n: matchCount, label: `${matchCount} job matches` },
    "/vault": { n: review, label: `${review} drafts to review` },
    "/tracker": { n: due, label: `${due} due today or overdue` },
  };

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === "Escape") {
        setAccountOpen(false);
        setMoreOn(null);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!accountOpen) return;
    function onDown(e: MouseEvent) {
      if (!(e.target instanceof Element && e.target.closest("[data-account]"))) setAccountOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [accountOpen]);

  const initial = (user.display_name || user.email || "?").slice(0, 1).toUpperCase();
  const moreActive = MORE_ITEMS.some((item) => location.pathname.startsWith(item.to));

  const accountMenu = accountOpen ? (
    <div className="account-menu" data-account role="dialog" aria-label="Account and appearance">
      <div className="account-menu-head">
        <strong>{user.display_name}</strong>
        <span className="muted small">{user.email}</span>
      </div>
      <div className="account-menu-sec">
        <span className="account-menu-label">Theme</span>
        <ThemeSwitch theme={theme} onTheme={setTheme} />
      </div>
      <div className="account-menu-sec">
        <button
          type="button"
          className="account-menu-btn"
          onClick={() => {
            setAccountOpen(false);
            signOut();
          }}
        >
          <LogoutIcon />
          <span>Sign out</span>
        </button>
      </div>
    </div>
  ) : null;

  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>

      <header className="phone-bar">
        <div className="phone-bar-left">
          {/* The page's own h1 carries the title for screen readers. */}
          <span className="phone-bar-title" aria-hidden="true">
            {location.pathname === "/" ? greeting(user.display_name) : pageTitle(location.pathname)}
          </span>
          {demo ? (
            <span className="demo-pill-light" role="note" title="Demo mode: everything here is made up">
              Demo
            </span>
          ) : null}
        </div>
        <div className="phone-bar-right">
          <button
            type="button"
            className="icon-btn"
            aria-label="Search or jump to"
            title="Search or jump to (Ctrl+K)"
            onClick={() => setPaletteOpen(true)}
          >
            <SearchIcon />
          </button>
          <button
            type="button"
            className="avatar-btn"
            data-account
            aria-label="Account menu"
            aria-expanded={accountOpen}
            onClick={() => setAccountOpen((v) => !v)}
          >
            <span className="avatar" aria-hidden="true">
              {initial}
            </span>
          </button>
        </div>
      </header>

      <aside id="sidebar" className="sidebar">
        <div className="side-brand">
          <Logo onDark />
          <span>CareerLine</span>
          {demo ? (
            <span className="demo-tag" role="note" title="Demo mode: everything here is made up, nothing leaves this server">
              Demo
            </span>
          ) : null}
        </div>

        <button
          type="button"
          className="side-find"
          onClick={() => setPaletteOpen(true)}
          aria-label="Search or jump to any screen"
        >
          <SearchIcon />
          <span>Search or jump to</span>
        </button>

        <nav aria-label="Main" className="side-nav">
          {PRIMARY_GROUPS.map((group, gi) => (
            <div key={gi} className={gi > 0 ? "side-group-gap" : undefined}>
              <ul className="nav-list">
                {group.map(({ to, label, icon: IconC, end }) => (
                  <li key={to}>
                    <NavLink to={to} end={end} className="nav-link">
                      <IconC />
                      <span>{label}</span>
                      {counts[to]?.n ? (
                        <span className="nav-count" aria-label={counts[to].label} title={counts[to].label}>
                          {counts[to].n}
                        </span>
                      ) : null}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          <ul className="nav-list">
            <li>
              <NavLink to="/guide" className="nav-link">
                <GuideIcon />
                <span>Guide</span>
              </NavLink>
            </li>
            <li>
              <NavLink to="/settings" className="nav-link">
                <GearIcon />
                <span>Settings</span>
                {twoStepOff ? <TwoStepOff /> : null}
              </NavLink>
            </li>
          </ul>

          <div className="account-anchor">
            <button
              type="button"
              className="account-trigger"
              data-account
              aria-expanded={accountOpen}
              aria-haspopup="dialog"
              onClick={() => setAccountOpen((v) => !v)}
            >
              <span className="avatar" aria-hidden="true">
                {initial}
              </span>
              <span className="account-name">{user.display_name}</span>
              <ChevronDownIcon />
            </button>
          </div>
        </div>
      </aside>

      {accountMenu}

      <main id="main" className="main" tabIndex={-1}>
        <ErrorBoundary page={location.pathname}>
          <Suspense fallback={<FullPageLoader />}>
            <Outlet />
          </Suspense>
        </ErrorBoundary>
      </main>

      <nav className="phone-nav" aria-label="Primary navigation">
        {PHONE_TABS.map(({ to, label, icon: IconC, end }) => (
          <NavLink key={to} to={to} end={end} className="phone-nav-item">
            <IconC />
            <span>{label}</span>
          </NavLink>
        ))}
        <button
          type="button"
          className={`phone-nav-item${moreOpen || moreActive ? " active" : ""}`}
          aria-expanded={moreOpen}
          aria-controls="more-drawer"
          onClick={() => setMoreOpen(!moreOpen)}
        >
          <MoreIcon />
          <span>More</span>
        </button>
      </nav>

      {moreOpen ? (
        <MoreSheet
          twoStepOff={twoStepOff}
          theme={theme}
          onTheme={setTheme}
          onSignOut={signOut}
          onClose={() => setMoreOpen(false)}
        />
      ) : null}

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}

function TwoStepOff() {
  return (
    <span className="nav-warn">
      <span className="dot" aria-hidden="true" />
      Two-step off
    </span>
  );
}

function ThemeSwitch({ theme, onTheme }: { theme: ThemeChoice; onTheme: (next: ThemeChoice) => void }) {
  return (
    <div className="theme-switch" role="radiogroup" aria-label="Theme">
      {THEMES.map(({ value, label, icon: IconC }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={theme === value}
          aria-label={label}
          title={label}
          className="theme-opt"
          onClick={() => onTheme(value)}
        >
          <IconC />
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}

/** The rest of the menu on a phone. */
function MoreSheet({
  twoStepOff,
  theme,
  onTheme,
  onSignOut,
  onClose,
}: {
  twoStepOff: boolean;
  theme: ThemeChoice;
  onTheme: (next: ThemeChoice) => void;
  onSignOut: () => void;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const onKeyDown = useFocusTrap(panel, onClose);
  return (
    <div
      className="scrim"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        id="more-drawer"
        ref={panel}
        className="more-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="More pages"
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div className="row-between">
          <h2>More</h2>
          <button type="button" className="icon-btn" aria-label="Close menu" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <ul className="more-list">
          {MORE_ITEMS.map(({ to, label, icon: IconC }) => (
            <li key={to}>
              <NavLink to={to} className="more-link" onClick={onClose}>
                <IconC />
                <span>{label}</span>
                {to === "/settings" && twoStepOff ? <TwoStepOff /> : null}
              </NavLink>
            </li>
          ))}
        </ul>
        <div className="more-sheet-foot">
          <ThemeSwitch theme={theme} onTheme={onTheme} />
          <button
            type="button"
            className="btn btn-secondary btn-block"
            onClick={() => {
              onClose();
              onSignOut();
            }}
          >
            <LogoutIcon />
            <span>Sign out</span>
          </button>
        </div>
      </div>
    </div>
  );
}
