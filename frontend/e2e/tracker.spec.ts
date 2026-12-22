// SPDX-License-Identifier: Apache-2.0
// Tracker end to end: application, stages, follow-up, timeline file, referral, offers.
// Everyone and everything here is fictional.
import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "e2e tracker battery staple";

function isoInDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("en-CA"); // YYYY-MM-DD in local time
}

async function moveTo(page: Page, stage: string) {
  await page.getByRole("button", { name: "Move stage" }).click();
  await page.getByRole("menuitem", { name: new RegExp(stage) }).click();
}

test("track an application from Saved to Offer and compare offers", async ({ page }) => {
  await page.goto("/register");
  await page.getByLabel("Name").fill("Casey Lin");
  await page.getByLabel("Email").fill("casey@example.test");
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Password again").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: /Good (morning|afternoon|evening), Casey/ })).toBeVisible();

  // --- create an application ---------------------------------------------------------
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: /Tracker/ }).click();
  await expect(page).toHaveURL(/\/tracker\/board$/);
  await page.getByRole("button", { name: "Add application" }).click();
  const addDialog = page.getByRole("dialog", { name: "Add application" });
  await addDialog.getByLabel("Job title").fill("Network Engineer");
  await addDialog.getByLabel("Company (optional)").fill("Tailspin Networks");
  await addDialog.getByLabel("Pay from (optional)").fill("50");
  await addDialog.getByLabel("Pay to (optional)").fill("60");
  await addDialog.getByLabel("Pay is per").selectOption("hour");
  await addDialog.getByRole("button", { name: "Add application" }).click();
  await expect(page.getByRole("heading", { name: "Network Engineer" })).toBeVisible();
  await expect(page.getByText(/Tailspin Networks, \$50 to \$60 an hour/)).toBeVisible();

  // --- move to Applied and accept the follow-up offer ----------------------------------
  await moveTo(page, "Applied");
  await expect(page.getByText("Moved “Network Engineer” to Applied.")).toBeVisible();
  await page.getByRole("button", { name: "Add reminder", exact: true }).click();
  await expect(page.getByRole("region", { name: "Next step" }).getByText("Follow up: Network Engineer")).toBeVisible();
  await page.getByRole("button", { name: "Open reminders" }).click();
  const reminders = page.getByRole("dialog", { name: "Reminders" });
  await expect(reminders.getByText("Follow up: Network Engineer")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("Moved to Applied")).toBeVisible(); // stage history in the timeline

  // --- timeline entry with an attachment, then download it ------------------------------
  await page.getByRole("button", { name: "Add a note" }).click();
  await page.getByLabel("What happened").selectOption("sent");
  await page.getByLabel("What you sent").fill("Resume v3 + cover letter");
  await page.getByLabel("Title (optional)").fill("Applied online");
  await page.getByLabel("Attach a file (optional)").setInputFiles({
    name: "cover-note.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Fictional cover note for an e2e test."),
  });
  await page.getByRole("button", { name: "Add to timeline" }).click();
  const sent = page.getByRole("region", { name: "Timeline" }).getByRole("listitem").filter({ hasText: "Applied online" });
  await expect(sent.getByText("Resume v3 + cover letter")).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await sent.getByRole("link", { name: "cover-note.txt" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("cover-note.txt");

  // --- referral from a new contact ------------------------------------------------------
  await page.getByRole("button", { name: "Add people" }).click();
  await page.getByRole("button", { name: "Add referral" }).click();
  await page.getByLabel("Who's referring you").selectOption("new");
  await page.getByLabel("Name", { exact: true }).fill("Sam Example");
  await page.getByLabel("Status").selectOption("asked");
  await page.getByLabel("Follow up on (optional)").fill(isoInDays(3));
  await page.getByRole("button", { name: "Add referral" }).click();
  await expect(page.getByLabel("Referral status for Sam Example")).toHaveValue("asked");
  await expect(page.getByText("Sam Example").first()).toBeVisible();
  await page.keyboard.press("Escape");

  // --- the reminder shows up on Overview ---------------------------------------------------
  await nav.getByRole("link", { name: "Today" }).click();
  const dueSoon = page.getByRole("region", { name: "This week" });
  await expect(dueSoon.getByText("Follow up: Network Engineer")).toBeVisible();
  await expect(dueSoon.getByText("Follow up on referral: Sam Example")).toBeVisible();

  // --- move to Offer and enter the offer -------------------------------------------------
  await nav.getByRole("link", { name: /Tracker/ }).click();
  await page.getByRole("link", { name: "Network Engineer" }).click();
  await moveTo(page, "Offer");
  await page.getByLabel("Base pay").fill("110000");
  await page.getByLabel("Paid days off (optional)").fill("20");
  await page.getByRole("button", { name: "Save offer" }).click();
  await expect(page.getByLabel("For this job").getByText(/\$110,000 a year/)).toBeVisible();

  // --- a second offer, then compare -------------------------------------------------------
  await page.getByRole("link", { name: "Back to tracker" }).click();
  await page.getByRole("button", { name: "Add application" }).click();
  const addDialog2 = page.getByRole("dialog", { name: "Add application" });
  await addDialog2.getByLabel("Job title").fill("Security Analyst");
  await addDialog2.getByLabel("Stage").selectOption("offer");
  await addDialog2.getByRole("button", { name: "Add application" }).click();
  await expect(page.getByRole("heading", { name: "Security Analyst" })).toBeVisible();
  await page.getByRole("button", { name: "Add offer details" }).click();
  await page.getByLabel("Base pay").fill("52");
  await page.getByLabel("Per", { exact: true }).selectOption("hour");
  await page.getByLabel("Commute, minutes one way (optional)").fill("15");
  await page.getByRole("button", { name: "Save offer" }).click();
  await page.getByRole("button", { name: "Open offer" }).first().click();
  await page.getByRole("link", { name: "Compare offers" }).click();
  await expect(page).toHaveURL(/\/tracker\/offers$/);

  const table = page.locator("table.data-table");
  await expect(table.getByRole("columnheader", { name: /Network Engineer/ })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: /Security Analyst/ })).toBeVisible();
  const yearly = table.getByRole("row", { name: /Works out to, yearly/ });
  await expect(yearly.locator("td.best")).toHaveText(/\$110,000/); // vs $108,160 at $52/hr
  const commute = table.getByRole("row", { name: /Commute/ });
  await expect(commute.locator("td.best")).toHaveCount(0); // only one offer has a commute
});
