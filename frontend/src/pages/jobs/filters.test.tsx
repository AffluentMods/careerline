// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Filters } from "../../lib/discovery";

const ZIPS = readFileSync("public/zips.txt", "utf8");
const EMPTY: Filters = {
  locations: [],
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
} as Filters;

beforeEach(() => vi.resetModules());
afterEach(() => vi.restoreAllMocks());

async function open(saved: Partial<Filters>, zips = ZIPS) {
  const puts: Filters[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (String(input) === "/zips.txt") return new Response(zips);
    if (init?.method === "PUT") puts.push(JSON.parse(String(init.body)) as Filters);
    return new Response(JSON.stringify(puts.at(-1) ?? { ...EMPTY, ...saved }));
  });
  const { FiltersTab } = await import("./FiltersTab");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <FiltersTab />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByLabelText("Home ZIP code");
  return puts;
}
const save = () => userEvent.click(screen.getByRole("button", { name: "Save filters" }));

it("saves the middle of a ZIP code as home", async () => {
  const puts = await open({});
  await userEvent.type(screen.getByLabelText("Home ZIP code"), "98188-1234");
  await userEvent.type(screen.getByLabelText("Miles"), "25");
  await save();
  await screen.findByText("Filters saved.");
  expect(puts[0]).toMatchObject({ home_lat: 47.447, home_lon: -122.272, radius_miles: 25 });
});

it("shows the ZIP code a saved home came from, and clears home with it", async () => {
  const puts = await open({ home_lat: 47.447, home_lon: -122.272 });
  const zip = screen.getByLabelText("Home ZIP code");
  await waitFor(() => expect(zip).toHaveValue("98188"));
  await userEvent.clear(zip);
  await save();
  await screen.findByText("Filters saved.");
  expect(puts[0]).toMatchObject({ home_lat: null, home_lon: null });
});

it("keeps coordinates typed by hand and shows them", async () => {
  const puts = await open({ home_lat: 47.4501, home_lon: -122.2609 });
  await waitFor(() => expect(screen.getByText(/^Advanced/).closest("details")).toHaveAttribute("open"));
  expect(screen.getByLabelText("Home ZIP code")).toHaveValue("");
  await save();
  await screen.findByText("Filters saved.");
  expect(puts[0]).toMatchObject({ home_lat: 47.4501, home_lon: -122.2609 });
});

it("saves nothing when the ZIP code is unknown", async () => {
  const puts = await open({});
  await userEvent.type(screen.getByLabelText("Home ZIP code"), "00000");
  await save();
  await screen.findByText(/isn't in the list/);
  expect(puts).toEqual([]);
});

it("says so when the list can't be loaded", async () => {
  const puts = await open({}, "<!doctype html>");
  await userEvent.type(screen.getByLabelText("Home ZIP code"), "98188");
  await save();
  await screen.findByText(/couldn't be loaded/);
  expect(puts).toEqual([]);
});
