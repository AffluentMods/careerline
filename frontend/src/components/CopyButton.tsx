// SPDX-License-Identifier: Apache-2.0
import { useState, type ReactNode } from "react";
import { copyText } from "../lib/clipboard";
import { Button } from "./ui";

/** Copies the text and says what happened. When copying is blocked, it says to select the text instead. */
export function CopyButton({
  text,
  label = "Copy",
  children,
  variant = "secondary",
  size = "sm",
}: {
  text: string;
  /** The full name that's read out, for example "Copy the API key". */
  label?: string;
  children?: ReactNode;
  variant?: "primary" | "secondary" | "ghost";
  size?: "sm" | "md";
}) {
  const [result, setResult] = useState<"copied" | "failed" | null>(null);

  async function copy() {
    const ok = await copyText(text);
    setResult(ok ? "copied" : "failed");
    if (ok) window.setTimeout(() => setResult(null), 2500);
  }

  return (
    <>
      <Button type="button" variant={variant} size={size} aria-label={label} onClick={() => void copy()}>
        {result === "copied" ? "Copied" : (children ?? "Copy")}
      </Button>
      <span role="status" className={result === "failed" ? "small muted" : "sr-only"}>
        {result === "copied"
          ? "Copied."
          : result === "failed"
            ? "Copying is blocked in this browser. Select the text and copy it yourself."
            : ""}
      </span>
    </>
  );
}
