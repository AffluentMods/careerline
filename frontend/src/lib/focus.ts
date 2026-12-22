// SPDX-License-Identifier: Apache-2.0
import { useEffect, type KeyboardEvent, type RefObject } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

const PREFERRED = ".drawer-body input, .drawer-body select, .drawer-body textarea, .drawer-body button";

/**
 * For panels over the page: takes the focus, keeps Tab inside, closes on Escape, and gives the focus
 * back afterwards. Put the returned handler on the panel. Render the panel only while it's open.
 */
export function useFocusTrap(
  panel: RefObject<HTMLElement | null>,
  onClose: () => void,
): (e: KeyboardEvent<HTMLElement>) => void {
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const box = panel.current;
    const first = box?.querySelector<HTMLElement>("[data-autofocus]") ?? box?.querySelector<HTMLElement>(PREFERRED);
    (first ?? box)?.focus();
    return () => before?.focus();
  }, [panel]);

  // When the focused control goes away (a form that closes after saving), the focus falls back to
  // the page behind, and keys no longer reach the panel. Catch them here.
  useEffect(() => {
    function onKey(e: globalThis.KeyboardEvent) {
      if (e.target !== document.body) return;
      // A panel opened later sits on top, so it answers first.
      const open = document.querySelectorAll('[aria-modal="true"]');
      if (open.length && panel.current && !panel.current.contains(open[open.length - 1] ?? null)) return;
      if (e.key === "Escape") onClose();
      else if (e.key === "Tab") {
        e.preventDefault();
        panel.current?.focus();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [panel, onClose]);

  return (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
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
  };
}
