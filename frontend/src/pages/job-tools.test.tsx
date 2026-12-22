// SPDX-License-Identifier: Apache-2.0
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mailtoLink } from "../lib/followups";
import { JobsPage } from "./jobs/JobsPage";
import { PostingPage } from "./jobs/PostingPage";
import { SourcesTab } from "./jobs/SourcesTab";
import { DocumentPage } from "./materials/DocumentPage";
import { OverviewPage } from "./Overview";
import { FollowUpsList } from "./tracker/FollowUps";

afterEach(() => vi.restoreAllMocks());

function json(body: unknown, status = 200) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

type Call = { url: string; method: string; body: unknown };

function mockApi(handler: (url: string, method: string, body: unknown) => Response | undefined) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    return handler(url, method, body) ?? json({ error: { code: "not_found", message: "Not found." } }, 404);
  });
  return calls;
}

function renderAt(path: string, routes: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>{routes}</Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const EMAIL_ADAPTER = {
  kind: "email_alerts",
  label: "Job alert emails (LinkedIn, Indeed, and more)",
  description: "Reads your job alert emails.",
  terms_url: "https://example.org",
  group: "inbox",
  min_interval_hours: 2,
  how_to: "1. Turn on alerts. 2. Create an app password.",
  config_fields: [
    { name: "host", label: "Mail server (IMAP)", required: true, default: "imap.gmail.com" },
    { name: "port", label: "Port", type: "number", default: 993 },
    { name: "sites", label: "Alert emails from", type: "multiselect", options: ["linkedin", "indeed", "governmentjobs", "workday", "microsoft", "usajobs"] },
  ],
  secret_fields: [
    { name: "username", label: "Email address", required: true },
    { name: "password", label: "App password", required: true, secret: true },
  ],
};
const REMOTIVE_ADAPTER = {
  kind: "remotive",
  label: "Remotive (remote jobs)",
  description: "Remote jobs.",
  terms_url: "https://example.org",
  group: "remote",
  min_interval_hours: 6,
  how_to: "",
  config_fields: [{ name: "keywords", label: "Keywords" }],
  secret_fields: [],
};

describe("job sources", () => {
  it("picks a source from grouped cards and fills in sensible defaults", async () => {
    const calls = mockApi((url, method) => {
      if (url.endsWith("/discovery/sources") && method === "GET") return json([]);
      if (url.endsWith("/discovery/adapters")) return json([EMAIL_ADAPTER, REMOTIVE_ADAPTER]);
      if (url.endsWith("/discovery/sources") && method === "POST") return json({ id: "s1" }, 201);
      return undefined;
    });
    renderAt("/", <Route path="/" element={<SourcesTab />} />);

    // With no sources yet, the picker opens by itself, grouped by kind.
    const inbox = await screen.findByRole("region", { name: /LinkedIn, Indeed/ });
    expect(within(screen.getByRole("region", { name: "Remote job boards" })).getByText("No key")).toBeInTheDocument();
    await userEvent.click(within(inbox).getByRole("button", { name: /Job alert emails/ }));

    expect(screen.getByText("Create an app password.")).toBeInTheDocument();
    expect(screen.getByLabelText("Mail server (IMAP)")).toHaveValue("imap.gmail.com");
    expect(screen.getByLabelText("Port")).toHaveValue(993);
    // A provider's minimum interval limits the choices.
    const every = screen.getByLabelText("Check every");
    expect(within(every).queryByRole("option", { name: "1 hour" })).not.toBeInTheDocument();

    for (const name of ["GovernmentJobs (NEOGOV)", "Workday career sites", "Microsoft Careers", "USAJOBS"]) {
      expect(screen.getByRole("checkbox", { name })).toBeChecked();
    }
    await userEvent.click(screen.getByRole("checkbox", { name: "Indeed" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Microsoft Careers" }));
    await userEvent.type(screen.getByLabelText("Email address"), "me@example.com");
    await userEvent.type(screen.getByLabelText("App password"), "app-pass");
    await userEvent.click(screen.getByRole("button", { name: "Add source" }));

    const post = calls.find((c) => c.method === "POST");
    expect(post?.body).toMatchObject({
      kind: "email_alerts",
      config: { host: "imap.gmail.com", port: 993, sites: ["linkedin", "governmentjobs", "workday", "usajobs"] },
      secret: { username: "me@example.com", password: "app-pass" },
    });
  });
});

const QUIET = {
  application_id: "a1",
  title: "Data Analyst",
  company: "Contoso",
  stage: "applied",
  last_activity: "2026-10-30T00:00:00Z",
  days_quiet: 16,
  follow_ups_sent: 0,
  contact_name: "Sam Ortiz",
};

describe("follow-ups", () => {
  it("drafts a follow-up, opens it in email, and marks it sent", async () => {
    const calls = mockApi((url, method) => {
      if (url.includes("/tracker/follow-ups")) return json([QUIET]);
      if (url.endsWith("/ai/settings")) return json({ provider: "none" });
      if (url.endsWith("/follow-up/draft"))
        return json({
          subject: "Following up: Data Analyst application",
          body: "Hi Sam,\n\nChecking in.\n\nJordan",
          to: "sam@contoso.example",
          number: 1,
          method: "rules",
          warnings: [],
        });
      if (url.endsWith("/follow-up/sent") && method === "POST") return json({ follow_ups_sent: 1 }, 201);
      return undefined;
    });
    renderAt("/", <Route path="/" element={<FollowUpsList />} />);

    expect(await screen.findByText("Quiet for 16 days")).toBeInTheDocument();
    expect(screen.getByText("Contoso, Sam Ortiz")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Follow up" }));
    // The plain draft is written as soon as the drawer opens.
    expect(await screen.findByLabelText("Subject")).toHaveValue("Following up: Data Analyst application");
    expect(calls.find((c) => c.url.endsWith("/follow-up/draft"))?.body).toMatchObject({ method: "rules" });
    // No AI configured: only the plain draft is offered.
    expect(screen.queryByRole("button", { name: "Write it with AI" })).not.toBeInTheDocument();
    // Opening the drawer or the email isn't sending: nothing is recorded yet.
    expect(calls.some((c) => c.url.endsWith("/follow-up/sent"))).toBe(false);
    const open = screen.getByRole("link", { name: "Open in email" });
    expect(open.getAttribute("href")).toMatch(/^mailto:sam%40contoso\.example\?subject=Following%20up/);
    await userEvent.click(screen.getByRole("button", { name: "I sent it" }));
    expect(calls.find((c) => c.url.endsWith("/follow-up/sent"))?.body).toMatchObject({
      subject: "Following up: Data Analyst application",
    });
  });

  it("builds mailto links without plus signs for spaces", () => {
    const link = mailtoLink({ subject: "A b", body: "c d", to: "x@y.example", number: 1, method: "rules", warnings: [] });
    expect(link).toBe("mailto:x%40y.example?subject=A%20b&body=c%20d");
  });
});

describe("materials", () => {
  it("shows what screening software reads, and keyword coverage", async () => {
    const doc = {
      id: "d1",
      kind: "resume",
      title: "Resume for Analyst",
      is_master: false,
      posting_id: "p1",
      application_id: null,
      target_title: "Analyst",
      target_company: "Contoso",
      method: "rules",
      model: "",
      flagged: 0,
      stale: false,
      created_at: "2026-11-01T00:00:00Z",
      updated_at: "2026-11-01T00:00:00Z",
      exported_at: null,
      content: {
        summary: null,
        experience: [],
        projects: [],
        education: [],
        certifications: [],
        skills: [],
        review: {
          summary: "Solid, but vague in places.",
          changes: [{ item_id: "i1", before: "Did reports", after: "Cut report time 40%", why: "Result first" }],
          discarded: [],
          missing: [
            { requirement: "Python", supported: true },
            { requirement: "Kubernetes", supported: false },
          ],
        },
      },
      sources: {},
    };
    mockApi((url) => {
      if (url.endsWith("/materials/documents/d1")) return json(doc);
      if (url.includes("/ats-check"))
        return json({
          format: "pdf",
          pages: 1,
          ok: false,
          flagged: 0,
          checks: [
            { id: "text", ok: true, label: "Text can be read", detail: "" },
            { id: "contact", ok: false, label: "Name and contact details come through", detail: "Not found as text: 555-0100" },
          ],
          keywords: { total: 4, covered: ["SQL", "Tableau"], could_add: ["Python"], gaps: ["Kubernetes"], score: 50 },
          text: "Jordan Rivera\nSUMMARY",
        });
      return undefined;
    });
    renderAt("/materials/d1", <Route path="/materials/:id" element={<DocumentPage />} />);

    expect(await screen.findByText("Solid, but vague in places.")).toBeInTheDocument();
    expect(screen.getByText(/Real gaps/).parentElement).toHaveTextContent("Kubernetes");
    await userEvent.click(screen.getByRole("button", { name: "Check the PDF" }));
    expect(await screen.findByText("Keyword match: 50%")).toBeInTheDocument();
    expect(screen.getByText(/In your vault but not on this page/).parentElement).toHaveTextContent("Python");
    expect(screen.getByText(/Not found as text: 555-0100/)).toBeInTheDocument();
  });
});

describe("today", () => {
  it("lists only the setup steps that are left, and the best new matches", async () => {
    mockApi((url) => {
      if (url.endsWith("/auth/me"))
        return json({ id: "u1", email: "a@b.c", display_name: "Jordan Rivera", is_owner: true, mfa_enabled: true, has_password: true });
      if (url.endsWith("/vault/summary"))
        return json({ kinds: { role: { total: 1, verified: 1 } }, stories: { total: 0, verified: 0 }, needs_review: 0 });
      if (url.endsWith("/discovery/sources")) return json([]);
      if (url.endsWith("/ai/settings")) return json({ provider: "none" });
      if (url.includes("/tracker/follow-ups")) return json([]);
      if (url.includes("/tracker/agenda")) return json([]);
      if (url.includes("/tracker/summary")) return json({ open_total: 0, stages: {} });
      if (url.includes("/discovery/postings"))
        return json({
          items: [
            {
              id: "p1",
              title: "Data Analyst",
              company: "Contoso",
              location: "Remote",
              work_mode: "remote",
              pay_min_cents: 9000000,
              pay_period: "year",
              currency: "USD",
              status: "new",
              score: { score: 82, method: "rules", summary: "", stale: false },
            },
          ],
          counts: { matches: 1 },
        });
      return undefined;
    });
    renderAt("/", <Route path="/" element={<OverviewPage />} />);

    expect(await screen.findByText(/Good (morning|afternoon|evening), Jordan/)).toBeInTheDocument();
    // Experience and two-step sign-in are done. Sources come first, AI can wait.
    const first = await screen.findByRole("region", { name: "Do this first" });
    expect(within(first).getByRole("heading", { name: "Tell CareerLine where to look" })).toBeInTheDocument();
    expect(within(first).getByRole("link", { name: "Add a source" })).toHaveAttribute("href", "/jobs/sources");
    const waiting = screen.getByRole("region", { name: "Also waiting" });
    expect(within(waiting).getByText("AI is off")).toBeInTheDocument();
    expect(within(waiting).getByRole("link", { name: "Continue" })).toHaveAttribute("href", "/settings/ai");
    const matches = await screen.findByRole("region", { name: "New matches" });
    expect(await within(matches).findByRole("link", { name: "Data Analyst" })).toHaveAttribute("href", "/jobs/postings/p1");
    expect(matches).toHaveTextContent(/Contoso/);
    expect(matches).toHaveTextContent(/\$90K a year/);
  });
});

describe("closed and unverified jobs", () => {
  const base = {
    company: "City of Tacoma",
    location: "Tacoma, WA",
    work_mode: null,
    pay_min_cents: null,
    pay_max_cents: null,
    pay_period: null,
    currency: "USD",
    shifts: [],
    clearance: null,
    employment_type: "",
    url: "https://example.com/job",
    posted_at: null,
    closes_on: "2026-12-15",
    first_seen_at: "2026-11-20T00:00:00Z",
    last_seen_at: "2026-11-30T00:00:00Z",
    checked_at: "2026-12-01T00:00:00Z",
    application_id: null,
    sources: ["Alert emails"],
    filter: { passed: true, reasons: [], preferred: false, pay_vs_target: null, distance_miles: null },
    score: null,
  };

  it("has a Closed tab that says why each job looks closed", async () => {
    mockApi((url) => {
      if (url.includes("/discovery/postings?view=closed"))
        return json({
          items: [
            {
              ...base,
              id: "p1",
              title: "Utility Technician I",
              status: "saved",
              freshness: "closed",
              closed_at: "2026-12-01T00:00:00Z",
              closed_reason: 'The page says "this job has expired".',
            },
            {
              ...base,
              id: "p2",
              title: "Office Assistant 2",
              status: "saved",
              freshness: "unverified",
              closed_at: null,
              closed_reason: "",
            },
          ],
          counts: { matches: 0, filtered: 0, saved: 1, closed: 1, dismissed: 0, all: 2 },
        });
      return undefined;
    });
    renderAt("/jobs/closed", <Route path="/jobs/:tab" element={<JobsPage />} />);
    expect(await screen.findByText("Utility Technician I")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Closed" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByText(/Looks closed .*this job has expired/)).toBeInTheDocument();
    expect(screen.getByText(/Not checked: this site doesn't allow automated checks/)).toBeInTheDocument();
    expect(screen.getAllByText(/closes Dec 15/).length).toBeGreaterThan(0);
  });
});

describe("employer types and score adjustments", () => {
  const SCORING = {
    weights: { public: 10, regulated: 6, big_tech: 2, private: 0, staffing_agency: -10, contract: -5, stretch: -3, equivalent: 3, eligible_list: 0 },
    defaults: { public: 10, regulated: 6, big_tech: 2, private: 0, staffing_agency: -10, contract: -5, stretch: -3, equivalent: 3, eligible_list: 0 },
    employers: [
      { name: "City of Tacoma", sector: "public" },
      { name: "MultiCare", sector: "regulated" },
    ],
    seeded: true,
    builtin_count: 150,
  };

  it("edits weights and the employer list, guessing the type of a new employer", async () => {
    const calls = mockApi((url, method, body) => {
      if (url.endsWith("/discovery/scoring") && method === "GET") return json(SCORING);
      if (url.endsWith("/discovery/scoring") && method === "PUT") return json({ ...SCORING, ...(body as object), seeded: false });
      if (url.endsWith("/discovery/scoring/classify"))
        return json({ sector: "public", source: "name", why: "from the company name" });
      return undefined;
    });
    renderAt("/jobs/employers", <Route path="/jobs/:tab" element={<JobsPage />} />);
    expect(await screen.findByText(/starts from your preferred companies/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Employer scoring" })).toHaveAttribute("aria-current", "page");

    const publicWeight = screen.getByLabelText("Public employer");
    await userEvent.clear(publicWeight);
    await userEvent.type(publicWeight, "15");
    expect(screen.getByText(/Default \+10\./)).toBeInTheDocument();

    const agency = screen.getByLabelText("Staffing agency");
    await userEvent.clear(agency);
    await userEvent.type(agency, "-12"); // a minus sign on its way to a number isn't reset
    expect(agency).toHaveValue("-12");

    const multicare = screen.getByLabelText("Employer name 2");
    await userEvent.type(multicare, " Health"); // keeps focus while typing
    expect(multicare).toHaveValue("MultiCare Health");
    await userEvent.selectOptions(screen.getByLabelText("Type of MultiCare Health"), "private");
    await userEvent.click(screen.getByRole("button", { name: "Add an employer" }));
    await userEvent.type(screen.getByLabelText("Employer name"), "Puyallup  School District");
    await userEvent.click(screen.getByRole("button", { name: "Add employer" }));
    expect(await screen.findByDisplayValue("Puyallup School District")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove City of Tacoma" }));

    await userEvent.click(screen.getByRole("button", { name: "Save scoring" }));
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.body).toEqual({
      weights: { ...SCORING.weights, public: 15, staffing_agency: -12 },
      employers: [
        { name: "MultiCare Health", sector: "private" },
        { name: "Puyallup School District", sector: "public" },
      ],
    });
    expect(await screen.findByText(/Every job's score now uses these settings/)).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Company name"), "Tacoma Community College");
    await userEvent.click(screen.getByRole("button", { name: "Check company" }));
    const result = await screen.findByText("Tacoma Community College", { selector: "strong" });
    expect(result.parentElement).toHaveTextContent("Tacoma Community College: Public employer, from the company name.");
  });

  it("shows a job's labels and how its score adds up", async () => {
    const adjustments = [
      { key: "public", points: 10, label: "public employer" },
      { key: "stretch", points: -3, label: "stretch: asks for 6+ years" },
    ];
    mockApi((url) => {
      if (url.endsWith("/ai/settings")) return json({ provider: "none" });
      if (url.endsWith("/discovery/postings/p1"))
        return json({
          id: "p1",
          title: "Senior Budget Analyst",
          company: "City of Tacoma",
          location: "Tacoma, WA",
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
          status: "new",
          application_id: null,
          freshness: null,
          checked_at: null,
          closed_at: null,
          closed_reason: "",
          sources: [],
          filter: { passed: true, reasons: [], preferred: false, pay_vs_target: null, distance_miles: null },
          score: { score: 79, method: "rules", summary: "", stale: false, base: 72, adjustments },
          score_confidence: "full",
          sector: "public",
          labels: [
            { key: "public", text: "Public employer", tone: "good", why: "from the built-in employer list" },
            { key: "years", text: "Stretch: 6+ years", tone: "warn", why: "Asks for 6 or more years of experience." },
            { key: "eligible_list", text: "Eligible list", tone: "neutral", why: "Hiring is from a ranked list." },
          ],
          description: "",
          sightings: [],
          score_detail: {
            score: 79,
            base_score: 72,
            adjustments,
            method: "rules",
            model: "",
            summary: "",
            matched: [],
            gaps: [],
            red_flags: [],
            stale: false,
            scored_at: "2026-12-01T00:00:00Z",
          },
        });
      return json([]);
    });
    renderAt("/jobs/postings/p1", <Route path="/jobs/postings/:id" element={<PostingPage />} />);
    const labels = await screen.findByRole("list", { name: "About this job" });
    expect(within(labels).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Public employer",
      "Stretch: 6+ years",
      "Eligible list",
    ]);
    expect(within(labels).getByText("Public employer")).toHaveAttribute("title", "from the built-in employer list");
    expect(screen.getByLabelText("Fit score 79 out of 100")).toHaveAttribute(
      "title",
      "Keyword fit 72, +10 public employer, −3 stretch: asks for 6+ years",
    );
    const table = screen.getByRole("table");
    const rows = within(table).getAllByRole("row").map((r) => r.textContent);
    expect(rows).toEqual([
      "Fit with your verified vault72",
      "Public employer+10",
      "Stretch: asks for 6+ years−3",
      "Score79",
    ]);
    expect(screen.getByRole("link", { name: /Change how employer type/ })).toHaveAttribute("href", "/jobs/employers");
  });
});
