// SPDX-License-Identifier: Apache-2.0
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it } from "vitest";
import { SlideDrawer } from "./ui";

function Page() {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(true);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open it</button>
      <SlideDrawer open={open} title="People" onClose={() => setOpen(false)}>
        {form ? <button onClick={() => setForm(false)}>Save</button> : <p>Saved</p>}
      </SlideDrawer>
    </>
  );
}

it("takes the focus, closes on Escape, and gives the focus back", async () => {
  render(<Page />);
  await userEvent.click(screen.getByRole("button", { name: "Open it" }));
  expect(screen.getByRole("dialog", { name: "People" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Open it" })).toHaveFocus();
});

it("still answers the keyboard after the focused control is gone", async () => {
  render(<Page />);
  await userEvent.click(screen.getByRole("button", { name: "Open it" }));
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(document.body).toHaveFocus();
  await userEvent.keyboard("{Tab}");
  expect(screen.getByRole("dialog")).toHaveFocus();
  (document.activeElement as HTMLElement).blur();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
