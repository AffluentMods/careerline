// SPDX-License-Identifier: Apache-2.0
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/Toast";
import { flushUndo, UNDO_MS, useUndo, type UndoableDelete } from "./undo";

let calls: { url: string; method: string; body: unknown; keepalive?: boolean }[] = [];
let status = 204;

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  status = 204;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      keepalive: init?.keepalive,
    });
    return status === 204
      ? new Response(null, { status })
      : new Response(JSON.stringify({ error: { code: "x", message: "The server said no." } }), { status });
  });
});
afterEach(async () => {
  await act(() => flushUndo());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function Rows({ change }: { change?: Partial<UndoableDelete> }) {
  const undo = useUndo();
  return (
    <>
      {["a", "b"].map((id) => (undo.isGone(id) ? null : <p key={id}>row {id}</p>))}
      <button
        onClick={() => undo.remove({ id: "a", text: "Row deleted.", path: "/rows/a", refresh: [["rows"]], ...change })}
      >
        Delete
      </button>
    </>
  );
}

function show(change?: Partial<UndoableDelete>) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <Rows change={change} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
}
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

it("hides the row at once and deletes it a few seconds later", async () => {
  show();
  expect(screen.queryByText("row a")).not.toBeInTheDocument();
  expect(screen.getByText("row b")).toBeInTheDocument();
  await wait(UNDO_MS - 100);
  expect(calls).toEqual([]);
  await wait(200);
  expect(calls).toMatchObject([{ url: "/api/v1/rows/a", method: "DELETE" }]);
});

it("sends nothing at all after Undo", async () => {
  show();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByText("row a")).toBeInTheDocument();
  await wait(UNDO_MS * 2);
  expect(calls).toEqual([]);
});

it("brings the row back and says so when deleting fails", async () => {
  status = 500;
  show();
  await wait(UNDO_MS);
  expect(screen.getByText("row a")).toBeInTheDocument();
  expect(screen.getByText("That wasn't deleted. The server said no.")).toBeInTheDocument();
});

it("counts a row that's already gone as deleted", async () => {
  status = 404;
  show();
  await wait(UNDO_MS);
  expect(calls).toHaveLength(1);
  expect(screen.queryByText(/wasn't deleted/)).not.toBeInTheDocument();
});

it("takes several rows with one Undo, and can send a change instead of a delete", async () => {
  show({ id: ["a", "b"], path: ["/rows/a", "/rows/b"], body: { action: "remove" } });
  expect(screen.queryByText(/^row/)).not.toBeInTheDocument();
  await wait(UNDO_MS);
  expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
    ["PATCH", "/api/v1/rows/a", { action: "remove" }],
    ["PATCH", "/api/v1/rows/b", { action: "remove" }],
  ]);
});

it("sends what's waiting when the page closes, and only once", async () => {
  show();
  window.dispatchEvent(new Event("pagehide"));
  await wait(UNDO_MS * 2);
  expect(calls).toMatchObject([{ method: "DELETE", keepalive: true }]);
});
