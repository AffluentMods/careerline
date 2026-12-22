// SPDX-License-Identifier: Apache-2.0
/** Copying text, also on a plain http address, where browsers turn the clipboard API off. */

/** Copy the text. Answers whether it worked, so the page never says "Copied" when it didn't. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Not allowed here. The older way below may still work.
  }
  return copyBySelecting(text);
}

function copyBySelecting(text: string): boolean {
  if (typeof document.execCommand !== "function") return false;
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const box = document.createElement("textarea");
  box.value = text;
  box.readOnly = true;
  box.setAttribute("aria-hidden", "true");
  box.style.position = "fixed";
  box.style.top = "0";
  box.style.opacity = "0";
  // Inside an open panel, focus outside of it would be pulled back before the copy.
  (before?.closest('[role="dialog"]') ?? document.body).appendChild(box);
  try {
    // Selecting alone doesn't focus the box in every browser, and then nothing is copied.
    box.focus({ preventScroll: true });
    box.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    box.remove();
    before?.focus({ preventScroll: true });
  }
}
