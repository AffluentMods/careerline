// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  addDays,
  agendaGroup,
  annualCents,
  attachmentType,
  centsToInput,
  daysBetween,
  formatAgo,
  formatDate,
  formatDay,
  formatDue,
  formatPay,
  groupByStage,
  hourlyCents,
  isPressing,
  localDate,
  localToday,
  nextStep,
  nextStepLine,
  parseMoney,
  postedDate,
  sortForBoard,
  stageDates,
  type ApplicationDetail,
  type TimelineEvent,
} from "./tracker";
import { summary } from "./tracker-fixtures";

describe("money", () => {
  it("parses user input into cents", () => {
    expect(parseMoney("52.50")).toBe(5250);
    expect(parseMoney("$110,000")).toBe(11_000_000);
    expect(parseMoney("52.5")).toBe(5250);
    expect(parseMoney(" ")).toBeNull();
    expect(parseMoney("12.345")).toBeNaN();
    expect(parseMoney("ten")).toBeNaN();
    expect(parseMoney("-5")).toBeNaN();
  });

  it("round-trips cents to an input value", () => {
    expect(centsToInput(11_000_000)).toBe("110000");
    expect(centsToInput(5250)).toBe("52.50");
    expect(centsToInput(null)).toBe("");
  });

  it("matches the server's annual and hourly maths", () => {
    expect(annualCents(5_000, "hour", 40)).toBe(10_400_000);
    expect(hourlyCents(10_000_000, "year", 40)).toBe(4_808);
    expect(hourlyCents(10_000_000, "year", 32)).toBe(6_010);
    expect(hourlyCents(5_000, "hour", 20)).toBe(5_000);
  });

  it("formats pay ranges", () => {
    const hourly = formatPay(summary({ pay_min_cents: 5_000, pay_max_cents: 6_500, pay_period: "hour" }));
    expect(hourly).toBe("$50 to $65 an hour");
    expect(formatPay(summary({}))).toBe("");
    expect(formatPay(summary({ pay_min_cents: 12_000_000, pay_max_cents: null, pay_period: "year" }))).toBe(
      "$120K a year",
    );
    expect(formatPay(summary({ pay_min_cents: 8_800_000, pay_max_cents: 10_200_000, pay_period: "year" }))).toBe(
      "$88K to $102K a year",
    );
    expect(formatPay(summary({ pay_min_cents: 2_150, pay_max_cents: 2_150, pay_period: "hour" }))).toBe("$21.50 an hour");
  });
});

describe("dates", () => {
  it("uses the local calendar date", () => {
    expect(localToday(new Date(2026, 10, 4, 23, 30))).toBe("2026-11-04");
    expect(addDays("2026-11-28", 7)).toBe("2026-12-05");
    expect(daysBetween("2026-11-04", "2026-11-01")).toBe(-3);
  });

  it("describes due dates", () => {
    expect(formatDue({ due_on: "2026-11-04", due_time: "09:30:00" }, "2026-11-04")).toBe("Today, 9:30 AM");
    expect(formatDue({ due_on: "2026-11-05", due_time: null }, "2026-11-04")).toBe("Tomorrow");
    expect(formatDue({ due_on: "2026-11-01", due_time: null }, "2026-11-04")).toBe("3 days overdue");
    expect(formatDue({ due_on: "2026-11-08", due_time: null }, "2026-11-04")).toBe("Sunday");
  });

  it("uses weekday names for the coming week and dates after that", () => {
    expect(formatDay("2026-11-03", "2026-11-04")).toBe("Yesterday");
    expect(formatDay("2026-11-10", "2026-11-04")).toBe("Tuesday");
    expect(formatDay("2026-11-11", "2026-11-04")).toBe("Nov 11");
    expect(formatDate("2027-01-05", "2026-12-20")).toBe("Jan 5");
    expect(formatDate("2024-03-10", "2026-11-04")).toBe("Mar 10, 2024");
  });

  it("says when something happened", () => {
    expect(formatAgo("2026-11-04T12:00:00", "2026-11-04")).toBe("today");
    expect(formatAgo("2026-11-03T12:00:00", "2026-11-04")).toBe("yesterday");
    expect(formatAgo("2026-10-31T12:00:00", "2026-11-04")).toBe("4 days ago");
    expect(formatAgo("2026-10-01T12:00:00", "2026-11-04")).toBe("Oct 1");
  });

  it("dates a moment by the calendar here, not in London", () => {
    const evening = new Date(2026, 10, 4, 23, 30);
    expect(localDate(evening.toISOString())).toBe("2026-11-04");
    expect(localDate("2026-11-04")).toBe("2026-11-04");
    expect(formatAgo(evening.toISOString(), "2026-11-04")).toBe("today");
  });

  it("keeps the day of a posting that only says a day", () => {
    expect(postedDate("2026-11-04T00:00:00Z")).toBe("2026-11-04");
    expect(postedDate("2026-11-04T00:00:00+00:00")).toBe("2026-11-04");
    const evening = new Date(2026, 10, 4, 23, 30);
    expect(postedDate(evening.toISOString())).toBe("2026-11-04");
  });

  it("words the next step, with a verb for deadlines", () => {
    const due = (source: string, due_on: string) => ({ source, due_on, due_time: null, title: "Send a thank-you note" });
    const today = "2026-11-04";
    expect(nextStep(due("reminder", today))).toBe("Send a thank-you note");
    expect(nextStep(due("application_deadline", today))).toBe("Apply");
    expect(nextStep(due("offer_deadline", today))).toBe("Decide on the offer");
    expect(nextStepLine(due("reminder", "2026-11-05"), today)).toBe("Send a thank-you note, tomorrow");
    expect(nextStepLine(due("application_deadline", "2026-11-20"), today)).toBe("Apply by Nov 20");
    expect(nextStepLine(due("application_deadline", today), today)).toBe("Apply today");
    expect(nextStepLine(due("offer_deadline", "2026-11-08"), today)).toBe("Decide by Sunday");
    expect(nextStepLine(due("offer_deadline", "2026-11-01"), today)).toBe("Decide: 3 days overdue");
  });

  it("dates each stage from the timeline, and trusts the applied date you typed", () => {
    const move = (to: string, occurred_at: string) =>
      ({ kind: "stage_change", occurred_at, data: { to } }) as unknown as TimelineEvent;
    const detail = {
      application: { applied_on: "2026-10-02" },
      events: [
        move("screening", "2026-10-12T12:00:00"),
        move("applied", "2026-10-05T12:00:00"),
        { kind: "note", occurred_at: "2026-10-20T12:00:00", data: {} } as unknown as TimelineEvent,
      ],
    } as unknown as ApplicationDetail;
    expect(stageDates(detail)).toEqual({ applied: "2026-10-02", screening: "2026-10-12" });
  });

  it("marks what's due now, and offers to answer this week", () => {
    const today = "2026-11-04";
    expect(isPressing({ source: "reminder", due_on: today }, today)).toBe(true);
    expect(isPressing({ source: "reminder", due_on: "2026-11-05" }, today)).toBe(false);
    expect(isPressing({ source: "offer_deadline", due_on: "2026-11-08" }, today)).toBe(true);
    expect(isPressing({ source: "offer_deadline", due_on: "2026-11-30" }, today)).toBe(false);
  });

  it("groups the agenda", () => {
    expect(agendaGroup("2026-11-01", "2026-11-04")).toBe("overdue");
    expect(agendaGroup("2026-11-04", "2026-11-04")).toBe("today");
    expect(agendaGroup("2026-11-11", "2026-11-04")).toBe("week");
    expect(agendaGroup("2026-11-12", "2026-11-04")).toBe("later");
  });
});

describe("board", () => {
  it("sorts by next due item, then most recent activity", () => {
    const apps = [
      summary({ id: "quiet-old", last_activity_at: "2026-10-01T00:00:00Z" }),
      summary({ id: "due-later", next_due: { due_on: "2026-11-20", due_time: null, title: "x", source: "reminder" } }),
      summary({ id: "quiet-new", last_activity_at: "2026-11-03T00:00:00Z" }),
      summary({ id: "due-soon", next_due: { due_on: "2026-11-05", due_time: "08:00:00", title: "x", source: "reminder" } }),
    ];
    expect(sortForBoard(apps).map((a) => a.id)).toEqual(["due-soon", "due-later", "quiet-new", "quiet-old"]);
  });

  it("groups by stage with every column present", () => {
    const groups = groupByStage([summary({ id: "a", stage: "applied" }), summary({ id: "b", stage: "rejected" })]);
    expect(groups.applied.map((a) => a.id)).toEqual(["a"]);
    expect(groups.rejected.map((a) => a.id)).toEqual(["b"]);
    expect(groups.saved).toEqual([]);
  });

  it("maps attachment file names to allowed types", () => {
    expect(attachmentType({ name: "Offer.PDF" })).toBe("application/pdf");
    expect(attachmentType({ name: "photo.jpeg" })).toBe("image/jpeg");
    expect(attachmentType({ name: "page.html" })).toBeNull();
    expect(attachmentType({ name: "logo.svg" })).toBeNull();
  });
});
