// SPDX-License-Identifier: Apache-2.0
// The session across the whole app: when it ends, when the server is away, and coming back.
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { api, ApiError } from "./lib/api";
import { createQueryClient, shouldRetry } from "./lib/query";

const STATUS = {
  has_users: true,
  registration_open: false,
  password_login: true,
  sso: { enabled: false, label: "single sign-on" },
  demo: false,
};
const USER = {
  id: "u1",
  email: "jordan@example.com",
  display_name: "Jordan Rivera",
  is_owner: true,
  mfa_enabled: true,
  has_password: true,
};

let session: "active" | "none" | "mfa_pending" = "active";
let away = false;
let calls: string[] = [];
let qc: QueryClient;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

beforeEach(() => {
  session = "active";
  away = false;
  calls = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input).replace("/api/v1", "");
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (away) throw new TypeError("Failed to fetch");
    if (url === "/auth/status") return json({ ...STATUS, session });
    if (url === "/auth/login") {
      session = "active";
      return json({ status: "ok", user: USER });
    }
    if (url === "/auth/logout") {
      session = "none";
      return new Response(null, { status: 204 });
    }
    if (session !== "active") return json({ error: { code: "unauthenticated", message: "Sign in first." } }, 401);
    if (url === "/auth/me") return json(USER);
    return json({ error: { code: "not_found", message: "Not found." } }, 404);
  });
});
afterEach(() => {
  qc.clear();
  vi.restoreAllMocks();
});

function open(path: string) {
  qc = createQueryClient();
  const router = createMemoryRouter([{ path: "*", element: <App /> }], { initialEntries: [path] });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const here = (router: ReturnType<typeof open>) => router.state.location.pathname + router.state.location.search;

it("goes to sign-in once when the session ends, and back to the same page afterwards", async () => {
  const router = open("/no-such-page?a=1");
  expect(await screen.findByRole("navigation", { name: "Main" })).toBeInTheDocument();

  session = "none";
  // Any request finds out, here one a page makes in the background.
  await act(() => api("/vault/summary").catch(() => undefined));
  expect(await screen.findByLabelText("Password")).toBeInTheDocument();
  expect(here(router)).toBe("/login?next=%2Fno-such-page%3Fa%3D1");

  // It stays there: no going back and forth, and no more requests.
  const before = calls.length;
  await act(() => new Promise((r) => setTimeout(r, 300)));
  expect(here(router)).toBe("/login?next=%2Fno-such-page%3Fa%3D1");
  expect(calls.length - before).toBeLessThan(3);

  await userEvent.type(screen.getByLabelText("Email"), USER.email);
  await userEvent.type(screen.getByLabelText("Password"), "a good password");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByRole("navigation", { name: "Main" })).toBeInTheDocument();
  expect(here(router)).toBe("/no-such-page?a=1");
});

it("asks for the code first when two-step sign-in isn't finished", async () => {
  session = "mfa_pending";
  const router = open("/settings/data");
  await waitFor(() => expect(here(router)).toBe("/login/verify?next=%2Fsettings%2Fdata"));
});

it("keeps the page up when the server can't be reached for a moment", async () => {
  const router = open("/no-such-page");
  await screen.findByRole("navigation", { name: "Main" });
  away = true;
  await act(async () => {
    void qc.invalidateQueries({ queryKey: ["auth"] });
    await new Promise((r) => setTimeout(r, 100));
  });
  expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument();
  expect(here(router)).toBe("/no-such-page");
});

it("starts on Today after signing out by hand, and drops the drafts", async () => {
  const router = open("/no-such-page");
  await screen.findByRole("navigation", { name: "Main" });
  localStorage.setItem("careerline.draft.note", JSON.stringify({ at: Date.now(), base: "", value: "x" }));
  await userEvent.click(screen.getByRole("button", { name: /Jordan Rivera/ }));
  await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(await screen.findByLabelText("Password")).toBeInTheDocument();
  expect(here(router)).toBe("/login");
  expect(localStorage.getItem("careerline.draft.note")).toBeNull();
});

it("tries again only when trying again can help", () => {
  expect(shouldRetry(0, new ApiError(404, "not_found", ""))).toBe(false);
  expect(shouldRetry(0, new ApiError(429, "rate_limited", ""))).toBe(false);
  expect(shouldRetry(0, new ApiError(503, "x", ""))).toBe(true);
  expect(shouldRetry(1, new ApiError(0, "network_error", ""))).toBe(true);
  expect(shouldRetry(2, new ApiError(0, "network_error", ""))).toBe(false);
});
