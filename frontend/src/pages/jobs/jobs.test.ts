// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { fitWord } from "../../components/ui";
import { splitList, type Posting, type Source } from "../../lib/discovery";
import { matchSentence, sortPostings } from "./JobsPage";
import { postingFacts, postingWhere } from "./posting-parts";
import { sourcesSentence, toPayload } from "./SourcesTab";

function posting(over: Partial<Posting>): Posting {
  return {
    id: "p",
    title: "Security Engineer",
    company: "Northwind Tools",
    location: "Springfield, ST",
    work_mode: "hybrid",
    pay_min_cents: 5000,
    pay_max_cents: 6500,
    pay_period: "hour",
    currency: "USD",
    shifts: ["day"],
    clearance: "secret",
    employment_type: "",
    url: "",
    posted_at: null,
    closes_on: null,
    first_seen_at: "",
    last_seen_at: "",
    status: "new",
    application_id: null,
    freshness: null,
    checked_at: null,
    closed_at: null,
    closed_reason: "",
    sources: [],
    filter: { passed: true, reasons: [], preferred: false, pay_vs_target: null, distance_miles: null },
    score: null,
    sector: "private",
    labels: [],
    ...over,
  };
}

describe("discovery helpers", () => {
  it("splits comma lists without duplicates", () => {
    expect(splitList(' Tier 1 SOC, tier 1 soc ,, "commission only"\nSeattle')).toEqual([
      "Tier 1 SOC",
      '"commission only"',
      "Seattle",
    ]);
  });

  it("builds source payloads from form values", () => {
    const fields = [
      { name: "what", label: "Keywords", required: true },
      { name: "distance_km", label: "Distance", type: "number" as const },
      { name: "remote_only", label: "Remote", type: "checkbox" as const },
      { name: "where", label: "Where" },
    ];
    expect(toPayload(fields, { what: " security ", distance_km: "25", remote_only: true, where: "" })).toEqual({
      what: "security",
      distance_km: 25,
      remote_only: true,
    });
  });

  it("describes postings", () => {
    expect(postingFacts(posting({}))).toEqual([
      ["Pay", "$50 to $65 an hour"],
      ["Where", "Springfield, ST, hybrid"],
      ["Shift", "Day"],
      ["Clearance", "Secret"],
    ]);
    const bare = posting({ work_mode: null, shifts: [], clearance: null, pay_min_cents: null, pay_max_cents: null });
    expect(postingFacts(bare)).toEqual([
      ["Pay", "No pay posted"],
      ["Where", "Springfield, ST"],
    ]);
    const near = { ...bare.filter, pay_vs_target: "above" as const, distance_miles: 7.6 };
    expect(postingFacts({ ...bare, filter: near })).toEqual([
      ["Pay", "No pay posted"],
      ["Against your target", "Above your target"],
      ["Where", "Springfield, ST, 8 miles from home"],
    ]);
  });

  it("never says the work mode twice", () => {
    expect(postingWhere({ location: "Remote", work_mode: "remote" })).toBe("Remote");
    expect(postingWhere({ location: "Remote, US", work_mode: "remote" })).toBe("Remote, US");
    expect(postingWhere({ location: "", work_mode: "onsite" })).toBe("On-site");
  });

  it("names scores by band", () => {
    expect([100, 80, 79, 60, 59, 0].map(fitWord)).toEqual(["Strong", "Strong", "Possible", "Possible", "Weak", "Weak"]);
  });

  it("sums up the matches in one sentence", () => {
    const scored = (score: number) =>
      posting({ score: { score, method: "rules", summary: "", stale: false, base: score, adjustments: [] } });
    expect(matchSentence([scored(100), scored(69), scored(66), scored(10)])).toBe(
      "1 strong match and 2 possible ones to look at.",
    );
    expect(matchSentence([scored(61)])).toBe("1 possible match to look at.");
    expect(matchSentence([scored(10)])).toBe("No strong matches right now.");
  });

  it("sorts by pay across hourly and yearly", () => {
    const hourly = posting({ id: "h" }); // $65 an hour is $135,200 a year
    const yearly = posting({ id: "y", pay_max_cents: 12_000_000, pay_period: "year" });
    expect(sortPostings([yearly, hourly], "pay").map((p) => p.id)).toEqual(["h", "y"]);
    expect(sortPostings([yearly, hourly], "fit").map((p) => p.id)).toEqual(["y", "h"]);
  });

  it("says plainly when no source is on", () => {
    const source = (over: Partial<Source>) => ({ enabled: true, last_status: "ok", ...over }) as Source;
    expect(sourcesSentence([source({ enabled: false })])).toBe("No source is on, so no new jobs are coming in.");
    expect(sourcesSentence([source({ last_status: "error" }), source({})])).toBe("1 source isn't working.");
    expect(sourcesSentence([source({}), source({})])).toBe("2 sources are on. New jobs come in by themselves.");
  });
});
