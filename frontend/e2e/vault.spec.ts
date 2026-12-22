// SPDX-License-Identifier: Apache-2.0
// Career Vault end to end: manual entries, resume import review, and a linked story.
// The resume fixture is fictional; regenerate it with:
//   cd backend/tests && ../.venv/Scripts/python -c "from resume_fixtures import make_docx; \
//   open('../../frontend/e2e/fixtures/casey-lin-resume.docx','wb').write(make_docx())"
import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PASSWORD = "e2e vault battery staple";
const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "casey-lin-resume.docx");

async function reviewCount(page: Page) {
  return page.getByRole("navigation", { name: "Main" }).getByLabel(/to review/);
}

test("build a vault by hand, import a resume, approve drafts, write a story", async ({ page }) => {
  // The auth spec created the owner; registration is open on the e2e server.
  await page.goto("/register");
  await page.getByLabel("Name").fill("Riley Park");
  await page.getByLabel("Email").fill("riley@example.test");
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Password again").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: /Good (morning|afternoon|evening), Riley/ })).toBeVisible();

  // --- add a role and an achievement by hand ------------------------------------------
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /Career Vault/ }).click();
  await expect(page).toHaveURL(/\/vault\/experience$/);
  await expect(page.getByRole("heading", { name: "Start your vault" })).toBeVisible();

  await page.getByRole("button", { name: "Add a role" }).first().click();
  await page.getByLabel("Official job title").fill("Network Engineer");
  await page.getByLabel("Employer (optional)").fill("Tailspin Networks");
  await page.getByLabel("Start (optional)").fill("2020-02");
  await expect(page.getByLabel(/I confirm this is accurate/)).toBeChecked();
  await page.getByRole("button", { name: "Add to vault" }).click();

  const role = page.locator("article.entry", { hasText: "Network Engineer" }).first();
  await expect(role.getByText("Draft", { exact: true })).toHaveCount(0);
  await expect(role.getByText("Tailspin Networks, February 2020 to now")).toBeVisible();

  await role.getByRole("button", { name: "Add a line" }).click();
  await page.getByLabel("Kind").selectOption("achievement");
  await page.getByLabel("Achievement", { exact: true }).fill("Migrated 12 branch offices to SD-WAN");
  await page.getByRole("button", { name: "Add to vault" }).click();
  await expect(role.getByText("Migrated 12 branch offices to SD-WAN")).toBeVisible();
  await expect(await reviewCount(page)).toHaveCount(0);

  // --- import a fictional resume and review the drafts --------------------------------
  await page.getByRole("link", { name: "Import a resume" }).click();
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.getByRole("heading", { name: "Review casey-lin-resume.docx" })).toBeVisible();
  await expect(page.getByText("10 drafts found in experience, education, skills. 10 left to review.")).toBeVisible();
  await expect(page.getByText("What we read")).toBeVisible();
  await expect(await reviewCount(page)).toHaveText("10");

  // Approve a role and its first bullet.
  await page.getByLabel("Select IT Support Specialist").check();
  await page.getByLabel("Select Resolved 40 tickets per week on average").check();
  await page.getByRole("button", { name: "Approve selected (2)" }).click();
  await expect(page.getByText("8 left to review.", { exact: false })).toBeVisible();
  await expect(page.getByLabel("Select Resolved 40 tickets per week on average")).toHaveCount(0);

  // Discard one draft.
  await page.getByLabel("Select Ticketing").check();
  await page.getByRole("button", { name: "Discard selected" }).click();
  await expect(page.getByText("7 left to review.", { exact: false })).toBeVisible();
  await expect(page.getByLabel("Select Ticketing")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
  // The server only hears about it once Undo is gone, a few seconds later.
  await expect(await reviewCount(page)).toHaveText("7", { timeout: 15_000 });

  // Drafts never show as usable; the approved role shows up in Experience.
  await page.getByRole("link", { name: "All imports" }).click();
  await page.getByRole("navigation", { name: "Vault sections" }).getByRole("link", { name: /^Experience/ }).click();
  const itRole = page.locator("article.entry", { hasText: "IT Support Specialist" }).first();
  await expect(itRole.locator(".row-between").first().getByText("Draft", { exact: true })).toHaveCount(0);
  const clerkRole = page.locator("article.entry", { hasText: "Desk Clerk" }).first();
  await expect(clerkRole.locator(".row-between").first().getByText("Draft", { exact: true })).toBeVisible();

  // --- write a story linked to the hand-entered achievement ---------------------------
  await page.getByRole("navigation", { name: "Vault sections" }).getByRole("link", { name: /^Stories/ }).click();
  await page.getByRole("button", { name: "Add a story" }).click();
  await page.getByLabel("Title").fill("Branch network migration");
  await page.getByLabel("Situation (optional)").fill("Twelve branch offices ran on aging leased lines.");
  await page.getByLabel("Result (optional)").fill("All twelve moved to SD-WAN with no unplanned downtime.");
  await page.getByLabel("Tags (optional)").fill("networking, project delivery");
  await page.getByRole("checkbox", { name: /Migrated 12 branch offices to SD-WAN/ }).check();
  await page.getByRole("button", { name: "Add story" }).click();

  const story = page.locator("article.story", { hasText: "Branch network migration" });
  await expect(story.getByText("Backed by: Migrated 12 branch offices to SD-WAN")).toBeVisible();
  await expect(story.getByText("project delivery")).toBeVisible();

  // Everything survives a reload (it's in the database, not just the page).
  await page.reload();
  await expect(page.locator("article.story", { hasText: "Branch network migration" })).toBeVisible();
  await expect(await reviewCount(page)).toHaveText("7");
});
