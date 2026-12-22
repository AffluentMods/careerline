// SPDX-License-Identifier: Apache-2.0
import {
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { CheckIcon, CloseIcon, SearchIcon } from "./icons";

export function Logo({ size = 28, onDark = false }: { size?: number; onDark?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      className={`logo-mark${onDark ? " logo-on-dark" : ""}`}
    >
      <rect width="32" height="32" rx="8" className="logo-bg" />
      <path d="M16 6c-4.4 0-8 3.4-8 7.7C8 19.5 16 26 16 26s8-6.5 8-12.3C24 9.4 20.4 6 16 6Z" className="logo-pin" />
      <circle cx="16" cy="13.5" r="3.2" className="logo-bg" />
    </svg>
  );
}

type FieldProps = InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode };

export function Field({ label, hint, id, ...input }: FieldProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  return (
    <div className="field">
      <label htmlFor={fieldId}>{label}</label>
      <input id={fieldId} aria-describedby={hintId} {...input} />
      {hint ? (
        <p id={hintId} className="field-hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

type TextAreaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string; hint?: ReactNode };

export function TextAreaField({ label, hint, id, rows = 3, ...rest }: TextAreaProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  return (
    <div className="field">
      <label htmlFor={fieldId}>{label}</label>
      <textarea id={fieldId} rows={rows} aria-describedby={hintId} {...rest} />
      {hint ? (
        <p id={hintId} className="field-hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
  hint?: ReactNode;
  options: { value: string; label: string }[];
  placeholder?: string;
};

export function SelectField({ label, hint, id, options, placeholder, ...rest }: SelectProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  return (
    <div className="field">
      <label htmlFor={fieldId}>{label}</label>
      <select id={fieldId} aria-describedby={hintId} {...rest}>
        {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {hint ? (
        <p id={hintId} className="field-hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** A search box: the magnifier says what it is, the label is read out. */
export function SearchField({
  label,
  value,
  onChange,
  placeholder = label,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
}) {
  return (
    <div className={`search-box${className ? ` ${className}` : ""}`}>
      <SearchIcon />
      <input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export function Checkbox({
  label,
  hint,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { label: ReactNode; hint?: ReactNode }) {
  return (
    <label className="check">
      <input type="checkbox" {...rest} />
      <span>
        {label}
        {hint ? <span className="field-hint check-hint">{hint}</span> : null}
      </span>
    </label>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
  busy?: boolean;
};

export function Button({
  variant = "primary",
  size = "md",
  busy,
  disabled,
  children,
  className,
  ...rest
}: ButtonProps) {
  return (
    <button
      className={`btn btn-${variant}${size === "sm" ? " btn-sm" : ""}${className ? ` ${className}` : ""}`}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <span className="spinner" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

export function Notice({ tone = "error", children }: { tone?: "error" | "info" | "success"; children: ReactNode }) {
  return (
    <div className={`notice notice-${tone}`} role={tone === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}

/** An on/off switch with its name and a line of help. */
export function Switch({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="switch-row">
      <div className="grow">
        <label htmlFor={id} className="row-title">
          {label}
        </label>
        {hint ? (
          <p id={`${id}-hint`} className="muted small">
            {hint}
          </p>
        ) : null}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={hint ? `${id}-hint` : undefined}
        disabled={disabled}
        className="switch"
        onClick={() => onChange(!checked)}
      />
    </div>
  );
}

/** One choice out of a few, each with a line that says what it means. */
export function RadioRows<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
}: {
  legend: string;
  name: string;
  value: T | "";
  options: { value: T; label: string; hint?: ReactNode }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="radio-rows">
      <legend>{legend}</legend>
      {options.map((o) => (
        <label key={o.value} className="radio-row">
          <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
          <span>
            <span className="row-title">{o.label}</span>
            {o.hint ? <span className="muted small">{o.hint}</span> : null}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** A settings block: its name and a line of help on the left, the controls on the right. */
export function SettingRow({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="set-row" aria-label={title}>
      <div>
        <h2>{title}</h2>
        {hint ? <p className="muted small">{hint}</p> : null}
      </div>
      <div className="set-body">{children}</div>
    </section>
  );
}

/** Asks before something is deleted or can't be undone. */
export function ConfirmRow({
  children,
  action,
  busy,
  onConfirm,
  onCancel,
}: {
  children: ReactNode;
  action: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="confirm-row" role="group" aria-label={action}>
      <span className="grow">{children}</span>
      <Button type="button" variant="danger" size="sm" busy={busy} onClick={onConfirm}>
        {action}
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
        Keep
      </Button>
    </div>
  );
}

/** The box in front of a reminder that marks it done. */
export function TaskCheck({ title, onDone }: { title: string; onDone: () => void }) {
  return (
    <button type="button" className="task-check" aria-label={`Mark "${title}" done`} onClick={onDone}>
      <CheckIcon />
    </button>
  );
}

/** The small round mark in front of a finished or unfinished item. */
export function DoneMark({ done }: { done: boolean }) {
  return (
    <span className={`done-mark${done ? " is-done" : ""}`}>
      {done ? <CheckIcon /> : null}
      <span className="sr-only">{done ? "Done:" : "Not done:"}</span>
    </span>
  );
}

/** A claim on the left, the vault fact behind it on the right, joined by a line. Dashed when nothing backs it. */
export function ProofRow({ claim, proof }: { claim: ReactNode; proof: ReactNode | null }) {
  return (
    <li className={`proof${proof ? "" : " proof-gap"}`}>
      <span>{claim}</span>
      <span className="proof-line" aria-hidden="true" />
      <span>{proof ?? "Nothing in your vault yet"}</span>
    </li>
  );
}

export function FullPageLoader() {
  return (
    <div className="full-center" role="status" aria-live="polite">
      <span className="spinner spinner-lg" aria-hidden="true" />
      <span className="sr-only">Loading</span>
    </div>
  );
}

export function fitWord(score: number): string {
  if (score >= 80) return "Strong";
  if (score >= 60) return "Possible";
  return "Weak";
}

export function fitClass(score: number): string {
  if (score >= 80) return "fit fit-s";
  if (score >= 60) return "fit fit-p";
  return "fit fit-w";
}

export function FitBadge({
  score,
  title,
  ariaLabel,
}: {
  score: number | null | undefined;
  title?: string;
  ariaLabel?: string;
}) {
  if (score === null || score === undefined) {
    return (
      <span className="fit fit-w" aria-label="Not scored">
        <span className="fit-n">?</span>
        <span className="fit-w-label">New</span>
      </span>
    );
  }
  const word = fitWord(score);
  return (
    <span
      className={fitClass(score)}
      title={title}
      aria-label={ariaLabel ?? `Fit score ${score} out of 100`}
    >
      <span className="fit-n">{score}</span>
      <span className="fit-w-label">{word}</span>
    </span>
  );
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/** A panel over the right side of the page. Keeps the focus inside, closes with Escape, and gives the focus back. */
export function SlideDrawer({
  open,
  title,
  subtitle,
  wide,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: ReactNode;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const first =
      panel.current?.querySelector<HTMLElement>("[data-autofocus]") ??
      panel.current?.querySelector<HTMLElement>(
        ".drawer-body input, .drawer-body select, .drawer-body textarea, .drawer-body button",
      );
    (first ?? panel.current)?.focus();
    return () => before?.focus();
  }, [open]);

  // When the focused control goes away (a form that closes after saving), the focus falls back to
  // the page behind, and keys no longer reach the panel. Catch them here.
  useEffect(() => {
    if (!open) return;
    function onKey(e: globalThis.KeyboardEvent) {
      if (e.target !== document.body) return;
      if (e.key === "Escape") onClose();
      else if (e.key === "Tab") {
        e.preventDefault();
        panel.current?.focus();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="drawer-scrim"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        className={`drawer${wide ? " drawer-wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          } else if (e.key === "Tab" && panel.current) {
            const all = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
              (el) => el.getClientRects().length > 0,
            );
            const edge = e.shiftKey ? all[0] : all[all.length - 1];
            if (document.activeElement === edge || document.activeElement === panel.current) {
              e.preventDefault();
              (e.shiftKey ? all[all.length - 1] : all[0])?.focus();
            }
          }
        }}
      >
        <header className="drawer-head">
          <div className="grow">
            <h2 id={titleId}>{title}</h2>
            {subtitle ? <p className="muted">{subtitle}</p> : null}
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </header>
        <div className="drawer-body">{children}</div>
      </div>
    </div>
  );
}
