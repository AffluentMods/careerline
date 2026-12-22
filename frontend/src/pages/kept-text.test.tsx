// SPDX-License-Identifier: Apache-2.0
// Pages that must not lose work: notes, sent copies, several jobs at once.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/Toast";
import { ApiError } from "../lib/api";
import type { DocSummary } from "../lib/materials";
import { PrepPage } from "./interview/InterviewPages";
import { JobsPage } from "./jobs/JobsPage";
import { FiltersTab } from "./jobs/FiltersTab";
import { likelySent, SentCopies } from "./tracker/SentCopies";

afterEach(() => vi.restoreAllMocks());

function json(body: unknown, status = 200) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}
const NOT_FOUND = () => json({ error: { code: "not_found", message: "Not found." } }, 404);

function show(path: string, routes: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <ToastProvider>
          <Routes>{routes}</Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return qc;
}

it("keeps a form and what was typed in it when a refresh fails", async () => {
  let away = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    if (away) throw new TypeError("Failed to fetch");
    if (!String(input).endsWith("/discovery/filters")) return new Response("");
    return json({
      locations: ["Tukwila"],
      exclude_keywords: [],
      require_keywords: [],
      preferred_companies: [],
      blocked_companies: [],
      shifts_wanted: [],
      shifts_excluded: [],
      remote_ok: true,
      hybrid_ok: true,
      onsite_ok: true,
      min_hourly_cents: null,
      target_hourly_cents: null,
      hide_unpaid_postings: false,
      clearance_held: "none",
      home_lat: null,
      home_lon: null,
      radius_miles: null,
    });
  });
  const qc = show("/", <Route path="/" element={<FiltersTab />} />);
  const cities = await screen.findByLabelText("Cities or regions");
  await userEvent.type(cities, ", Seattle");
  away = true;
  await act(() => qc.invalidateQueries());
  expect(await screen.findByText(/Couldn't refresh/)).toBeInTheDocument();
  expect(screen.getByLabelText("Cities or regions")).toBe(cities);
  expect(cities).toHaveValue("Tukwila, Seattle");
  expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
});

it("saves interview notes when the box loses focus, and says so when it can't", async () => {
  let works = false;
  let notes = "";
  const sent: unknown[] = [];
  const prep = () => ({
    id: "pr1",
    posting_id: null,
    application_id: null,
    target_title: "Data Analyst",
    target_company: "Fabrikam Labs",
    method: "rules",
    questions: [{ id: "q1", question: "Why this job?", category: "company", why: "Common.", story_ids: [], notes }],
    stories: {},
    created_at: "2026-12-01T00:00:00Z",
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (init?.method === "PATCH") {
      const body = JSON.parse(String(init.body)) as { notes: string };
      sent.push(body);
      if (!works) return json({ error: { code: "unavailable", message: "Try later." } }, 503);
      notes = body.notes;
      return json(prep());
    }
    if (url.endsWith("/preps/pr1")) return json(prep());
    if (url.endsWith("/vault/stories") || url.endsWith("/vault/entries")) return json([]);
    return NOT_FOUND();
  });
  show("/interview/pr1", <Route path="/interview/:prepId" element={<PrepPage />} />);
  if (!screen.queryByLabelText("Your notes")) {
    const question = await screen.findByRole("button", { name: /Why this job/ });
    if (!screen.queryByLabelText("Your notes")) await userEvent.click(question);
  }
  const box = await screen.findByLabelText("Your notes");
  await userEvent.type(box, "Their maps");
  fireEvent.blur(box);
  expect(await screen.findByText(/Your notes weren't saved\. Try later/)).toBeInTheDocument();
  expect(box).toHaveValue("Their maps");
  expect(localStorage.getItem("careerline.draft.notes-pr1-q1")).toContain("Their maps");

  works = true;
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Saved")).toBeInTheDocument();
  expect(sent.at(-1)).toMatchObject({ notes: "Their maps" });
  expect(localStorage.getItem("careerline.draft.notes-pr1-q1")).toBeNull();
});

const doc = (id: string, kind: DocSummary["kind"], day: string) =>
  ({ id, kind, title: `${kind} ${id}`, created_at: `2026-12-${day}T12:00:00Z` }) as DocSummary;

it("suggests the newest resume and letter as what was sent", async () => {
  const docs = [doc("r1", "resume", "01"), doc("l1", "cover_letter", "02"), doc("r2", "resume", "03")];
  expect(likelySent(docs)).toEqual(["r2", "l1"]);
  const onMove = vi
    .fn<(ids: string[]) => Promise<void>>()
    .mockRejectedValueOnce(new ApiError(409, "unverified_content", "Check 1 line first."))
    .mockResolvedValue();
  show("/", <Route path="/" element={<SentCopies title="Data Analyst" docs={docs} onMove={onMove} onClose={() => {}} />} />);
  await userEvent.click(screen.getByRole("button", { name: "Keep copies and move" }));
  expect(await screen.findByText(/Check 1 line first\. Open the document to check it/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("checkbox", { name: /cover_letter l1/ }));
  await userEvent.click(screen.getByRole("button", { name: "Keep a copy and move" }));
  await waitFor(() => expect(onMove).toHaveBeenLastCalledWith(["r2"]));
});

it("moves a job without copies when nothing here was sent", async () => {
  const onMove = vi.fn<(ids: string[]) => Promise<void>>().mockResolvedValue();
  show(
    "/",
    <Route path="/" element={<SentCopies title="Clerk" docs={[doc("r1", "resume", "01")]} onMove={onMove} onClose={() => {}} />} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Move without copies" }));
  expect(onMove).toHaveBeenCalledWith([]);
});

it("dismisses several jobs at once and puts them back with Undo", async () => {
  const job = (id: string, status = "new") => ({
    id,
    title: `Job ${id}`,
    company: "Fabrikam",
    location: "",
    work_mode: null,
    pay_min_cents: null,
    pay_max_cents: null,
    pay_period: null,
    currency: "USD",
    shifts: [],
    clearance: null,
    employment_type: "",
    url: "",
    posted_at: null,
    closes_on: null,
    first_seen_at: "2026-12-01T00:00:00Z",
    last_seen_at: "2026-12-01T00:00:00Z",
    status,
    application_id: null,
    freshness: null,
    checked_at: null,
    closed_at: null,
    closed_reason: "",
    sources: [],
    filter: { passed: true, reasons: [], preferred: false, pay_vs_target: null, distance_miles: null },
    score: null,
    sector: "unknown",
    labels: [],
  });
  const bulk: unknown[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith("/discovery/postings/bulk")) {
      bulk.push(JSON.parse(String(init?.body)));
      return json({ updated: 1 });
    }
    if (url.includes("/discovery/postings?"))
      return json({
        items: [job("a"), job("b", "saved"), job("c", "tracked")],
        total: 3,
        counts: { matches: 3, saved: 1, filtered: 0, closed: 0, dismissed: 0, all: 3 },
      });
    return NOT_FOUND();
  });
  show("/jobs/matches", <Route path="/jobs/:tab" element={<JobsPage />} />);
  await userEvent.click(await screen.findByRole("button", { name: "Select" }));
  const bar = screen.getByRole("group", { name: "Selected jobs" });
  expect(within(bar).getByRole("button", { name: "Dismiss" })).toBeDisabled();
  await userEvent.click(screen.getByLabelText("Select Job a at Fabrikam"));
  expect(within(bar).getByText("1 selected")).toBeInTheDocument();
  await userEvent.click(within(bar).getByRole("button", { name: "Select all 3" }));
  await userEvent.click(within(bar).getByRole("button", { name: "Dismiss" }));
  expect(await screen.findByText("Dismissed 2 jobs")).toBeInTheDocument();
  // The tracked one stays as it is.
  expect(bulk).toEqual([{ ids: ["a", "b"], status: "dismissed" }]);
  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(bulk).toHaveLength(3));
  expect(bulk.slice(1)).toEqual([
    { ids: ["a"], status: "new" },
    { ids: ["b"], status: "saved" },
  ]);
});
