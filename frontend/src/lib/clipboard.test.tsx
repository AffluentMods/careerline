// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CopyButton } from "../components/CopyButton";
import { copyText } from "./clipboard";

function clipboard(value: unknown) {
  Object.defineProperty(navigator, "clipboard", { value, configurable: true });
}

function oldWay(result: boolean) {
  const seen: string[] = [];
  const exec = vi.fn(() => {
    seen.push((document.activeElement as HTMLTextAreaElement).value);
    return result;
  });
  Object.defineProperty(document, "execCommand", { value: exec, configurable: true });
  return { exec, seen };
}

afterEach(() => {
  clipboard(undefined);
  Object.defineProperty(document, "execCommand", { value: undefined, configurable: true });
});

it("uses the browser's clipboard when it's there", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  clipboard({ writeText });
  const { exec } = oldWay(true);
  expect(await copyText("hello")).toBe(true);
  expect(writeText).toHaveBeenCalledWith("hello");
  expect(exec).not.toHaveBeenCalled();
});

it("still copies on a plain http address, where the clipboard is missing", async () => {
  clipboard(undefined);
  const { seen } = oldWay(true);
  expect(await copyText("a key")).toBe(true);
  expect(seen).toEqual(["a key"]);
  expect(document.querySelector("textarea")).toBeNull();
});

it("falls back when the browser refuses, and says no when nothing works", async () => {
  clipboard({ writeText: vi.fn().mockRejectedValue(new Error("denied")) });
  oldWay(false);
  expect(await copyText("x")).toBe(false);
});

it("never says Copied when nothing was copied", async () => {
  clipboard(undefined);
  render(<CopyButton text="abc" label="Copy the key" />);
  const button = screen.getByRole("button", { name: "Copy the key" });
  fireEvent.click(button);
  expect(await screen.findByText(/Copying is blocked/)).toBeInTheDocument();
  expect(button).toHaveTextContent("Copy");
  expect(button).not.toHaveTextContent("Copied");

  clipboard({ writeText: vi.fn().mockResolvedValue(undefined) });
  fireEvent.click(button);
  expect(await screen.findByText("Copied.")).toBeInTheDocument();
  expect(button).toHaveTextContent("Copied");
});
