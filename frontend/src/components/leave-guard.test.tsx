// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { createMemoryRouter, Link, RouterProvider, useNavigate } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { useDraft } from "../lib/drafts";
import { useLeave } from "../lib/unsaved";
import { ErrorBoundary, isMissingFile } from "./ErrorBoundary";
import { LeaveDialog, LeaveGuard } from "./LeaveGuard";
import { SlideDrawer } from "./ui";

function Note({ onClose }: { onClose?: () => void }) {
  const draft = useDraft("note", "");
  const leave = useLeave();
  const navigate = useNavigate();
  return (
    <>
      <textarea aria-label="Note" value={draft.value} onChange={(e) => draft.set(e.target.value)} />
      <button onClick={() => leave(() => onClose?.())}>Cancel</button>
      <button
        onClick={() => {
          draft.done();
          navigate("/next");
        }}
      >
        Save
      </button>
    </>
  );
}

function Page() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Link to="/next">Next page</Link>
      <Link to="/login">Sign-in page</Link>
      <button onClick={() => setOpen(true)}>Open panel</button>
      <SlideDrawer open={open} title="Panel" onClose={() => setOpen(false)}>
        <Note onClose={() => setOpen(false)} />
      </SlideDrawer>
    </>
  );
}

function show(first = "/") {
  const wrap = (page: ReactNode) => (
    <>
      {page}
      <LeaveGuard />
      <LeaveDialog />
    </>
  );
  const router = createMemoryRouter(
    [
      { path: "/", element: wrap(<Page />) },
      {
        path: "/form",
        element: wrap(
          <>
            <Link to="/next">Next page</Link>
            <Link to="/login">Sign-in page</Link>
            <Note />
          </>,
        ),
      },
      { path: "*", element: wrap(<p>another page</p>) },
    ],
    { initialEntries: ["/before", first] },
  );
  render(<RouterProvider router={router} />);
  return router;
}
const type = (value: string) => fireEvent.change(screen.getByLabelText("Note"), { target: { value } });
const click = (name: string, role = "button") => fireEvent.click(screen.getByRole(role, { name }));
const question = () => screen.queryByRole("alertdialog", { name: "Leave without saving?" });

it("closes an untouched panel without a question", () => {
  show();
  click("Open panel");
  click("Close");
  expect(question()).toBeNull();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("asks before a panel throws typed text away, on every way out", async () => {
  show();
  click("Open panel");
  type("half a thought");
  for (const out of [
    () => click("Close"),
    () => click("Cancel"),
    () => fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
    () => fireEvent.mouseDown(document.querySelector(".drawer-scrim")!),
  ]) {
    out();
    expect(question()).toBeInTheDocument();
    click("Keep editing");
    await waitFor(() => expect(question()).toBeNull());
    expect(screen.getByLabelText("Note")).toHaveValue("half a thought");
  }
  click("Close");
  click("Discard changes");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  click("Open panel");
  expect(screen.getByLabelText("Note")).toHaveValue("");
});

it("asks before a link or the Back button leaves a page", async () => {
  const router = show("/form");
  type("half a thought");
  click("Next page", "link");
  expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
  click("Keep editing");
  await waitFor(() => expect(question()).toBeNull());
  expect(router.state.location.pathname).toBe("/form");

  await act(() => router.navigate(-1));
  expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
  click("Discard changes");
  expect(await screen.findByText("another page")).toBeInTheDocument();
  expect(router.state.location.pathname).toBe("/before");
  expect(localStorage).toHaveLength(0);
});

it("doesn't ask after saving", async () => {
  const router = show("/form");
  type("done");
  click("Save");
  expect(await screen.findByText("another page")).toBeInTheDocument();
  expect(question()).toBeNull();
  expect(router.state.location.pathname).toBe("/next");
});

it("lets an ended session reach the sign-in page, and keeps the text for later", async () => {
  const router = show("/form");
  type("typed before the session ended");
  click("Sign-in page", "link");
  expect(await screen.findByText("another page")).toBeInTheDocument();
  expect(question()).toBeNull();
  await act(() => router.navigate("/form"));
  expect(screen.getByLabelText("Note")).toHaveValue("typed before the session ended");
});

it("warns before the tab closes only while something is unsaved", () => {
  show("/form");
  const closing = () => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };
  expect(closing()).toBe(false);
  type("x");
  expect(closing()).toBe(true);
  type("");
  expect(closing()).toBe(false);
});

it("reloads once for a page file that's gone after an update, then shows a way out", () => {
  sessionStorage.clear();
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const reload = vi.fn();
  function Broken(): never {
    throw new TypeError("Failed to fetch dynamically imported module: /assets/GuidePage-1.js");
  }
  const page = (
    <ErrorBoundary reload={reload}>
      <Broken />
    </ErrorBoundary>
  );
  render(page).unmount();
  render(page);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("heading", { name: "This page couldn't be loaded" })).toBeInTheDocument();
  click("Reload");
  expect(reload).toHaveBeenCalledTimes(2);
  expect(isMissingFile(new Error("x is undefined"))).toBe(false);
  quiet.mockRestore();
  sessionStorage.clear();
});
