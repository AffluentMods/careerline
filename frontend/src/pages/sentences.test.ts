// SPDX-License-Identifier: Apache-2.0
/** The one-line summaries at the top of pages, and the small rules behind them. */
import { describe, expect, it } from "vitest";
import type { Posting } from "../lib/discovery";
import type { AgendaItem } from "../lib/tracker";
import { summary } from "../lib/tracker-fixtures";
import { mockRounds, nextInterview } from "./interview/InterviewPages";
import { materialsSentence } from "./materials/MaterialsPage";
import { todaySentence, worthALook } from "./Overview";

const TODAY = "2026-11-04";
const due = (over: Partial<AgendaItem>) => ({ source: "reminder", kind: "follow_up", due_on: TODAY, ...over }) as AgendaItem;

describe("today", () => {
  it("puts what's due first, then offers, then quiet ones, then matches", () => {
    expect(todaySentence([due({})], 2, 3, TODAY)).toBe("1 follow-up is due today.");
    expect(todaySentence([due({}), due({ kind: "task", due_on: "2026-11-01" })], 0, 0, TODAY)).toBe(
      "2 things are due or overdue.",
    );
    expect(todaySentence([due({ source: "offer_deadline", kind: "deadline", due_on: "2026-11-08" })], 0, 0, TODAY)).toBe(
      "An offer needs an answer by Sunday.",
    );
    expect(todaySentence([], 1, 3, TODAY)).toBe("1 application has gone quiet.");
    expect(todaySentence([], 0, 3, TODAY)).toBe("3 new matches to look at.");
    expect(todaySentence([], 0, 0, TODAY)).toBe("Nothing urgent right now.");
  });

  it("offers new jobs that fit or aren't scored yet, three at most", () => {
    const job = (id: string, score: number | null, status = "new") =>
      ({ id, status, score: score === null ? null : { score } }) as unknown as Posting;
    const jobs = [job("weak", 59), job("saved", 90, "saved"), job("a", 60), job("b", null), job("c", 80), job("d", 81)];
    expect(worthALook(jobs).map((j) => j.id)).toEqual(["a", "b", "c"]);
  });
});

describe("materials", () => {
  it("counts documents and points at lines to check", () => {
    expect(materialsSentence([])).toMatch(/verified vault facts/);
    expect(materialsSentence([{ kind: "resume", flagged: 0 }])).toBe("1 resume, ready to send.");
    expect(
      materialsSentence([
        { kind: "resume", flagged: 0 },
        { kind: "resume", flagged: 2 },
        { kind: "cover_letter", flagged: 0 },
      ]),
    ).toBe("2 resumes and 1 cover letter. 1 has lines to check before you send it.");
  });
});

describe("interviews", () => {
  it("picks an interview before a screen, and the soonest of them", () => {
    const on = (due_on: string) => ({ due_on, due_time: null, title: "x", source: "reminder" });
    const apps = [
      summary({ id: "screen", stage: "screening", next_due: on("2026-11-05") }),
      summary({ id: "later", stage: "interviewing", next_due: on("2026-11-20") }),
      summary({ id: "sooner", stage: "interviewing", next_due: on("2026-11-10") }),
      summary({ id: "offer", stage: "offer", next_due: on("2026-11-05") }),
    ];
    expect(nextInterview(apps)?.id).toBe("sooner");
    // A thank-you note means that interview is over.
    const thanks = { ...on("2026-11-05"), title: "Send a thank-you note after the interview" };
    const panel = { ...on("2026-11-12"), title: "Prepare for the panel interview" };
    expect(
      nextInterview([
        summary({ id: "done", stage: "interviewing", next_due: thanks }),
        summary({ id: "ahead", stage: "interviewing", next_due: panel }),
      ])?.id,
    ).toBe("ahead");
    expect(nextInterview([summary({ stage: "saved" })])).toBeUndefined();
  });

  it("pairs each answer with its question and the feedback that followed", () => {
    const rounds = mockRounds([
      { role: "interviewer", text: "Q1" },
      { role: "candidate", text: "A1" },
      { role: "interviewer", text: "Q2" },
      { role: "candidate", text: "A2" },
    ] as Parameters<typeof mockRounds>[0]);
    // The second answer has no feedback yet.
    expect(rounds.map((r) => [r.question, r.answer, r.feedback.text])).toEqual([["Q1", "A1", "Q2"]]);
  });
});
