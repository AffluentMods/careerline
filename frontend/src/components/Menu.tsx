// SPDX-License-Identifier: Apache-2.0
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { MoreIcon } from "./icons";

export interface MenuItem {
  label: string;
  onSelect?: () => void;
  /** A page inside CareerLine. */
  to?: string;
  /** A file download or outside link. */
  href?: string;
  download?: boolean;
  danger?: boolean;
}

/**
 * A button that opens a short list of actions. Works with the mouse, touch and the keyboard:
 * arrows move, Home and End jump, Escape closes and gives the focus back to the button.
 */
export function Menu({
  label,
  items,
  children,
  className = "icon-btn",
  align = "right",
}: {
  /** What the button is for. Read out, and shown as a tooltip on icon buttons. */
  label: string;
  items: MenuItem[];
  children?: ReactNode;
  className?: string;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    function onDown(e: MouseEvent) {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  function close() {
    setOpen(false);
    button.current?.focus();
  }

  function toggle() {
    const box = button.current?.getBoundingClientRect();
    // Open upwards when the list wouldn't fit below the button.
    if (box) setUp(window.innerHeight - box.bottom < items.length * 40 + 30 && box.top > items.length * 40 + 30);
    setOpen((v) => !v);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (!open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === "Tab") {
      setOpen(false);
      return;
    }
    const all = [...(list.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "ArrowDown"
        ? (at + 1) % all.length
        : e.key === "ArrowUp"
          ? (at - 1 + all.length) % all.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? all.length - 1
              : -1;
    if (next >= 0) {
      e.preventDefault();
      all[next]?.focus();
    }
  }

  return (
    <div className="menu-wrap" ref={wrap} onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        className={className}
        aria-label={label}
        title={children ? undefined : label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={toggle}
      >
        {children ?? <MoreIcon />}
      </button>
      {open ? (
        <div
          ref={list}
          id={id}
          role="menu"
          aria-label={label}
          className={`menu${align === "left" ? " menu-left" : ""}${up ? " menu-up" : ""}`}
        >
          {items.map((item) => {
            const props = {
              role: "menuitem",
              tabIndex: -1,
              className: item.danger ? "menu-danger" : undefined,
            };
            if (item.to) {
              return (
                <Link key={item.label} to={item.to} {...props} onClick={() => setOpen(false)}>
                  {item.label}
                </Link>
              );
            }
            if (item.href) {
              return (
                <a
                  key={item.label}
                  href={item.href}
                  {...(item.download ? { download: true } : { target: "_blank", rel: "noopener noreferrer" })}
                  {...props}
                  onClick={() => setOpen(false)}
                >
                  {item.label}
                </a>
              );
            }
            return (
              <button
                key={item.label}
                type="button"
                {...props}
                onClick={() => {
                  close();
                  item.onSelect?.();
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
