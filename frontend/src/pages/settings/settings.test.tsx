// SPDX-License-Identifier: Apache-2.0
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackupStatus } from "../../lib/data";
import { hasUnsaved } from "../../lib/unsaved";
import { SecurityPage } from "../Security";
import { keyStillFits, parsePrice } from "./AiSettingsPage";
import { leadOptions } from "./NotificationsPage";
import { backupState } from "./SettingsLayout";

afterEach(() => vi.restoreAllMocks());

function json(body: unknown, status = 200) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

const USER = {
  id: "u1",
  email: "jordan@example.com",
  display_name: "Jordan Rivera",
  is_owner: false,
  mfa_enabled: false,
  has_password: true,
};
const STATUS = {
  has_users: true,
  registration_open: false,
  session: "active",
  password_login: true,
  sso: { enabled: false, label: "Authelia" },
  demo: false,
};

describe("the security page", () => {
  let user = USER;
  let calls: { url: string; method: string; body: unknown }[] = [];
  let answers: Record<string, () => Response> = {};

  beforeEach(() => {
    user = USER;
    calls = [];
    answers = {};
  });

  function open() {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input).replace("/api/v1", "");
      const method = init?.method ?? "GET";
      if (method !== "GET") calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const special = answers[`${method} ${url}`];
      if (special) return special();
      if (url === "/auth/status") return json(STATUS);
      if (url === "/auth/me") return json(user);
      if (url === "/auth/sessions") return json([]);
      if (url.startsWith("/auth/activity"))
        return json([
          { at: "2026-12-01T12:00:00Z", action: "login", label: "Signed in", ip: "192.0.2.10" },
          { at: "2026-11-30T12:00:00Z", action: "login_failed", label: "Wrong password", ip: null },
        ]);
      if (url === "/auth/reauth") return new Response(null, { status: 204 });
      return json({ error: { code: "not_found", message: "Not found." } }, 404);
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <SecurityPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }
  const press = async (name: string) => userEvent.click(await screen.findByRole("button", { name }));

  it("lists what happened on the account", async () => {
    open();
    const list = await screen.findByRole("list", { name: "Recent activity" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent(/Signed in.*192\.0\.2\.10/);
    expect(rows[1]).toHaveTextContent(/Wrong password.*unknown address/);
  });

  it("changes the email after checking the password", async () => {
    answers["POST /auth/email"] = () => json({ ...USER, email: "new@example.com" });
    open();
    await press("Change email");
    await userEvent.type(screen.getByLabelText("New email"), "new@example.com");
    await userEvent.type(screen.getByLabelText("Your password"), "a good password");
    await press("Save email");
    expect(await screen.findByText(/Email changed/)).toBeInTheDocument();
    expect(calls.map((c) => c.url)).toEqual(["/auth/reauth", "/auth/email"]);
    expect(calls[1]!.body).toEqual({ email: "new@example.com", password: "a good password" });
  });

  it("shows a refused email next to the field and keeps what was typed", async () => {
    answers["POST /auth/email"] = () =>
      json(
        {
          error: {
            code: "invalid_request",
            message: "Some fields are invalid.",
            fields: [{ loc: ["body", "email"], msg: "Value error, enter a valid email address" }],
          },
        },
        422,
      );
    open();
    await press("Change email");
    await userEvent.type(screen.getByLabelText("New email"), "new@example.com");
    await userEvent.type(screen.getByLabelText("Your password"), "a good password");
    await press("Save email");
    expect(await screen.findByText("enter a valid email address")).toBeInTheDocument();
    expect(screen.getByLabelText("New email")).toHaveValue("new@example.com");
  });

  it("deletes the account only after the email is typed out", async () => {
    answers["DELETE /auth/account"] = () => new Response(null, { status: 204 });
    open();
    await press("Delete account");
    const confirm = screen.getByRole("button", { name: "Delete my account" });
    expect(confirm).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Type jordan@example.com to confirm"), "jordan@example.co");
    await userEvent.type(screen.getByLabelText("Your password"), "a good password");
    expect(confirm).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Type jordan@example.com to confirm"), "m");
    await userEvent.click(confirm);
    await vi.waitFor(() => expect(calls.at(-1)?.url).toBe("/auth/account"));
    expect(calls.at(-1)).toEqual({ url: "/auth/account", method: "DELETE", body: { confirm_email: "jordan@example.com" } });
  });

  it("explains two-step sign-in to an account without a password, instead of asking for one", async () => {
    user = { ...USER, has_password: false };
    open();
    expect(await screen.findByText(/You sign in with Authelia, which has its own two-step setting/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Turn on" })).not.toBeInTheDocument();
  });

  it("guards the recovery codes until they're saved", async () => {
    answers["POST /auth/mfa/setup"] = () => json({ secret: "ABCDEFGH", otpauth_uri: "otpauth://totp/x?secret=ABCDEFGH" });
    answers["POST /auth/mfa/enable"] = () => json({ recovery_codes: ["aaaa-bbbb", "cccc-dddd"] });
    open();
    await press("Turn on");
    await userEvent.type(screen.getByLabelText("Confirm your password"), "a good password");
    await press("Continue");
    await userEvent.type(await screen.findByLabelText("Code"), "123456");
    await press("Turn on");
    expect(await screen.findByText("aaaa-bbbb")).toBeInTheDocument();
    expect(hasUnsaved()).toBe(true);
    await press("I've saved them");
    expect(hasUnsaved()).toBe(false);
  });
});

describe("settings helpers", () => {
  it("reads prices per million tokens", () => {
    expect(parsePrice("")).toBeNull();
    expect(parsePrice(" $2.50 ")).toBe(2.5);
    expect(parsePrice(".25")).toBe(0.25);
    expect(parsePrice("cheap")).toBeNaN();
    expect(parsePrice("-1")).toBeNaN();
  });

  it("says when a saved key belongs to another service", () => {
    const saved = { provider: "openai", base_url: "https://one.example/v1/", has_api_key: true } as const;
    expect(keyStillFits(saved, "openai", "https://one.example/v1")).toBe(true);
    expect(keyStillFits(saved, "openai", "https://two.example/v1")).toBe(false);
    expect(keyStillFits(saved, "anthropic", "https://one.example/v1")).toBe(false);
    expect(keyStillFits({ ...saved, has_api_key: false }, "openai", saved.base_url)).toBe(false);
  });

  it("keeps an unusual lead time in the list, in order", () => {
    const plain = leadOptions(60).map((o) => Number(o.value));
    expect(plain).toContain(60);
    const own = leadOptions(45).map((o) => Number(o.value));
    expect(own).toContain(45);
    expect(own).toEqual([...own].sort((a, b) => a - b));
    expect(own).toHaveLength(plain.length + 1);
  });

  it("says how the backups are doing", () => {
    const b: BackupStatus = {
      enabled: true,
      directory: "/backups",
      interval_hours: 24,
      keep: 7,
      key_source: "",
      files: [],
      last_job_status: "done",
      last_job_error: "",
      last_job_at: null,
    };
    expect(backupState({ ...b, enabled: false })).toBe("Backups are off");
    expect(backupState(b)).toBe("No backups yet");
    expect(backupState({ ...b, last_job_status: "failed" })).toBe("The last backup failed");
    expect(backupState({ ...b, last_success_at: new Date().toISOString() })).toBe("Backed up today");
    expect(backupState({ ...b, last_success_at: "2026-11-01T00:00:00Z", stale: true })).toBe("No recent backup");
    expect(backupState({ ...b, last_success_at: new Date().toISOString(), copy_error: "disk full" })).toBe(
      "The second copy failed",
    );
  });
});
