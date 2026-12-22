// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { DraftNotice } from "../components/FormExtras";
import { claimDrafts, clearAllDrafts, rebase, useDraft } from "./drafts";
import { hasUnsaved } from "./unsaved";

interface Form {
  name: string;
  city: string;
}

function Editor({ saved, id = "form" }: { saved: Form; id?: string | null }) {
  const draft = useDraft(id, saved);
  return (
    <>
      <DraftNotice draft={draft} />
      <input aria-label="Name" value={draft.value.name} onChange={(e) => draft.set((v) => ({ ...v, name: e.target.value }))} />
      <output>{draft.value.city}</output>
      <button onClick={() => draft.done()}>Save</button>
      <button onClick={draft.reset}>Reset</button>
    </>
  );
}

const SAVED = { name: "Ana", city: "Oslo" };
const type = (value: string) => fireEvent.change(screen.getByLabelText("Name"), { target: { value } });

it("brings typed text back after a reload, and says so", () => {
  const first = render(<Editor saved={SAVED} />);
  expect(hasUnsaved()).toBe(false);
  type("Bea");
  expect(hasUnsaved()).toBe(true);
  first.unmount();
  expect(hasUnsaved()).toBe(false);

  render(<Editor saved={SAVED} />);
  expect(screen.getByLabelText("Name")).toHaveValue("Bea");
  expect(screen.getByText(/This is what you typed before/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Start over" }));
  expect(screen.getByLabelText("Name")).toHaveValue("Ana");
  expect(localStorage).toHaveLength(0);
});

it("forgets the draft once it's saved", () => {
  const first = render(<Editor saved={SAVED} />);
  type("Bea");
  expect(localStorage).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(hasUnsaved()).toBe(false);
  expect(localStorage).toHaveLength(0);
  first.unmount();
  render(<Editor saved={SAVED} />);
  expect(screen.getByLabelText("Name")).toHaveValue("Ana");
});

it("keeps what was typed when newer data arrives, and takes the rest of it", () => {
  const view = render(<Editor saved={SAVED} />);
  type("Bea");
  view.rerender(<Editor saved={{ name: "Cid", city: "Rome" }} />);
  expect(screen.getByLabelText("Name")).toHaveValue("Bea");
  expect(screen.getByRole("status", { name: "" })).toHaveTextContent("Rome");
});

it("follows newer data in a form nobody touched", () => {
  const view = render(<Editor saved={SAVED} />);
  view.rerender(<Editor saved={{ name: "Cid", city: "Rome" }} />);
  expect(screen.getByLabelText("Name")).toHaveValue("Cid");
  expect(hasUnsaved()).toBe(false);
});

it("writes nothing to the browser without a key, but still guards the text", () => {
  render(<Editor saved={SAVED} id={null} />);
  type("private");
  expect(hasUnsaved()).toBe(true);
  expect(localStorage).toHaveLength(0);
});

it("drops drafts that are too old or unreadable", () => {
  localStorage.setItem("careerline.draft.form", "{not json");
  const first = render(<Editor saved={SAVED} />);
  expect(screen.getByLabelText("Name")).toHaveValue("Ana");
  first.unmount();
  localStorage.setItem(
    "careerline.draft.form",
    JSON.stringify({ at: Date.now() - 31 * 86_400_000, base: SAVED, value: { ...SAVED, name: "Old" } }),
  );
  render(<Editor saved={SAVED} />);
  expect(screen.getByLabelText("Name")).toHaveValue("Ana");
});

it("never shows one account's drafts to the next one", () => {
  claimDrafts("u1");
  localStorage.setItem("careerline.draft.form", "{}");
  localStorage.setItem("careerline.theme", "dark");
  claimDrafts("u1");
  expect(localStorage.getItem("careerline.draft.form")).toBe("{}");
  claimDrafts("u2");
  expect(localStorage.getItem("careerline.draft.form")).toBeNull();
  localStorage.setItem("careerline.draft.other", "{}");
  clearAllDrafts();
  expect(localStorage.getItem("careerline.draft.other")).toBeNull();
  expect(localStorage.getItem("careerline.theme")).toBe("dark");
});

it("merges field by field, and keeps plain text whole", () => {
  expect(rebase({ a: 1, b: 1 }, { a: 2, b: 1 }, { a: 5, b: 6 })).toEqual({ a: 2, b: 6 });
  expect(rebase("old", "typed", "newer")).toBe("typed");
  expect(rebase("old", "old", "newer")).toBe("newer");
});
