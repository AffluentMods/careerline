// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { withLinesUnder } from "../pages/vault/imports";
import { docRows, documentTitle, factsFor, needsCheck, places, shownRows, type DocDetail } from "./materials";
import type { Entry } from "./vault";
import { groupVersions, jobKey } from "./versions";

const line = (id: string, over = {}) => ({ id, text: `line ${id}`, fact_ids: [`f-${id}`], status: "linked", reason: "", ...over });

function resume(over: object = {}): DocDetail {
  return {
    id: "d1",
    kind: "resume",
    title: "",
    is_master: false,
    target_title: "Data Analyst",
    target_company: "Fabrikam Labs",
    content: {
      summary: line("s"),
      experience: [
        { id: "r1", fact_id: "r1", title: "Analyst", employer: "Fabrikam", dates: "", bullets: [line("a"), line("b", { stale: true })] },
        { id: "r2", fact_id: "r2", title: "Clerk", employer: "Contoso", dates: "", hidden: true, bullets: [line("c")] },
      ],
      projects: [],
      education: [{ id: "e1", fact_id: "ed1", text: "BSc" }],
      certifications: [],
      skills: [{ id: "k1", category: "Data", names: ["SQL", "Python"], fact_ids: ["sk1"] }],
      ...over,
    },
    sources: {},
  } as unknown as DocDetail;
}

describe("the lines of a document", () => {
  it("lists everything that can be picked, in reading order", () => {
    const rows = docRows(resume());
    expect(rows.map((r) => r.id)).toEqual(["s", "r1", "a", "b", "r2", "c", "e1", "k1"]);
    expect(rows.find((r) => r.id === "s")).toMatchObject({ canMove: false });
    expect(rows.find((r) => r.id === "a")).toMatchObject({ first: true, last: false, parent: "r1", what: "line" });
    expect(rows.find((r) => r.id === "k1")).toMatchObject({ what: "skills", text: "Data: SQL, Python" });
  });

  it("leaves out headings an older server gives no id", () => {
    const old = resume({ experience: [{ fact_id: "r1", title: "Analyst", dates: "", bullets: [line("a")] }], education: [], skills: [] });
    expect(docRows(old).map((r) => r.id)).toEqual(["s", "a"]);
  });

  it("hides the lines under a hidden or deleted heading too", () => {
    const rows = docRows(resume());
    expect(shownRows(rows).map((r) => r.id)).toEqual(["s", "r1", "a", "b", "e1", "k1"]);
    expect(shownRows(rows, (id) => id === "r1").map((r) => r.id)).toEqual(["s", "e1", "k1"]);
    expect(rows.filter(needsCheck).map((r) => r.id)).toEqual(["b"]);
  });

  it("offers only facts that fit the place and aren't used yet", () => {
    const fact = (id: string, over: Partial<Entry>) => ({ id, kind: "achievement", parent_id: "r1", usable: true, ...over }) as Entry;
    const entries = [
      fact("f-a", {}),
      fact("free", {}),
      fact("draft", { usable: false }),
      fact("elsewhere", { parent_id: "r2" }),
      fact("sk1", { kind: "skill", parent_id: null }),
      fact("sk2", { kind: "skill", parent_id: null }),
    ];
    const doc = resume();
    const where = (value: string) => places(doc).find((p) => p.value === value)!;
    expect(where("experience:r1").label).toBe("A line under Analyst, Fabrikam");
    expect(factsFor(where("experience:r1"), doc, entries).map((e) => e.id)).toEqual(["free"]);
    expect(factsFor(where("skills"), doc, entries).map((e) => e.id)).toEqual(["sk2"]);
    // There is one summary at most.
    expect(where("summary")).toBeUndefined();
    expect(places(resume({ summary: null })).some((p) => p.value === "summary")).toBe(true);
  });
});

it("names a document by what the user called it, or by its job", () => {
  const base = { kind: "resume", is_master: false, target_title: "Data Analyst", target_company: "Fabrikam", title: "" } as const;
  expect(documentTitle(base)).toBe("Resume for Data Analyst");
  expect(documentTitle({ ...base, title: "Resume for Data Analyst at Fabrikam" })).toBe("Resume for Data Analyst");
  expect(documentTitle({ ...base, title: "The short one" })).toBe("The short one");
  expect(documentTitle({ ...base, is_master: true })).toBe("Master resume");
});

it("groups the versions for one job, newest first", () => {
  const doc = (id: string, day: string, posting_id: string | null, target_title = "Analyst") => ({
    id,
    created_at: `2026-12-${day}T12:00:00Z`,
    posting_id,
    application_id: null,
    target_title,
    target_company: "Fabrikam",
  });
  const groups = groupVersions(
    [doc("a", "01", "p1"), doc("b", "05", "p2"), doc("c", "09", "p1"), doc("d", "02", null), doc("e", "03", null, "ANALYST")],
    jobKey,
  );
  expect(groups.map((g) => [g.latest.id, g.older.map((d) => d.id)])).toEqual([
    ["c", ["a"]],
    ["b", []],
    ["e", ["d"]],
  ]);
});

it("counts the lines that go along when a draft role is discarded", () => {
  const entry = (id: string, parent_id: string | null) => ({ id, parent_id }) as Entry;
  const entries = [entry("x", "y"), entry("y", "r"), entry("r", null), entry("other", null)];
  expect(withLinesUnder(["r"], entries).sort()).toEqual(["r", "x", "y"]);
  expect(withLinesUnder(["other"], entries)).toEqual(["other"]);
});
