// SPDX-License-Identifier: Apache-2.0
/** Tailored materials: generated resumes and cover letters with fact-check status. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, apiDownload, ApiError, saveBlob } from "./api";
import { flushUndo } from "./undo";
import type { Entry, Kind } from "./vault";

export type ItemStatus = "linked" | "flagged" | "approved";

export interface DocItem {
  id: string;
  text: string;
  fact_ids: string[];
  status: ItemStatus;
  reason: string;
  /** The facts behind this line changed after it was written. */
  stale?: boolean;
  /** Kept here, but left out of the file. */
  hidden?: boolean;
}

/** A heading or skill group: it can move, hide and go out of date like a line. */
interface Block {
  id?: string;
  stale?: boolean;
  hidden?: boolean;
}

export interface ResumeEntry extends Block {
  fact_id: string;
  title?: string;
  employer?: string;
  location?: string;
  name?: string;
  role?: string;
  url?: string;
  dates: string;
  bullets: DocItem[];
}

export interface ResumeContent {
  summary: DocItem | null;
  experience: ResumeEntry[];
  projects: ResumeEntry[];
  education: (Block & { fact_id: string; text: string })[];
  certifications: (Block & { fact_id: string; text: string })[];
  skills: (Block & { category: string; names: string[]; fact_ids: string[] })[];
}

export interface LetterContent {
  company: string;
  role: string;
  paragraphs: DocItem[];
}

export interface DocSummary {
  id: string;
  kind: "resume" | "cover_letter";
  title: string;
  is_master: boolean;
  posting_id: string | null;
  application_id: string | null;
  target_title: string;
  target_company: string;
  method: "rules" | "ai";
  model: string;
  flagged: number;
  stale: boolean;
  created_at: string;
  updated_at: string;
  exported_at: string | null;
  /** Lines that no longer match the vault. */
  stale_count?: number;
  /** "2 of 4": which one of the versions for the same job this is. */
  version_label?: string;
  latest?: boolean;
}

export type Section =
  | "summary"
  | "experience"
  | "projects"
  | "education"
  | "certifications"
  | "skills"
  | "paragraphs";

export type ItemAction = "approve" | "edit" | "remove" | "hide" | "restore";

/** One thing on the page that can be picked: a line, a heading, or a group of skills. */
export interface DocRow {
  id: string;
  what: "line" | "heading" | "skills";
  text: string;
  section: Section;
  stale: boolean;
  hidden: boolean;
  flagged: boolean;
  /** The role or project a line sits under. */
  parent: string | null;
  /** Only for lines. */
  item?: DocItem;
  first: boolean;
  last: boolean;
  /** The summary has a fixed place. */
  canMove: boolean;
}

/** Everything on the page in reading order. Headings only count once the server gives them an id. */
export function docRows(d: DocDetail): DocRow[] {
  const out: DocRow[] = [];
  const line = (item: DocItem, section: Section, parent: string | null, i: number, all: number, canMove = true) =>
    out.push({
      id: item.id,
      what: "line",
      text: item.text,
      section,
      stale: Boolean(item.stale),
      hidden: Boolean(item.hidden),
      flagged: item.status === "flagged",
      parent,
      item,
      first: i === 0,
      last: i === all - 1,
      canMove,
    });
  if (!isResume(d)) {
    const rows = (d.content as LetterContent).paragraphs;
    rows.forEach((p, i) => line(p, "paragraphs", null, i, rows.length));
    return out;
  }
  const c = d.content;
  const block = (b: Block, what: "heading" | "skills", text: string, section: Section, i: number, all: number) => {
    if (!b.id) return;
    out.push({
      id: b.id,
      what,
      text,
      section,
      stale: Boolean(b.stale),
      hidden: Boolean(b.hidden),
      flagged: false,
      parent: null,
      first: i === 0,
      last: i === all - 1,
      canMove: true,
    });
  };
  if (c.summary) line(c.summary, "summary", null, 0, 1, false);
  for (const section of ["experience", "projects"] as const) {
    c[section].forEach((e, i) => {
      block(e, "heading", headingText(e), section, i, c[section].length);
      e.bullets.forEach((b, j) => line(b, section, e.fact_id, j, e.bullets.length));
    });
  }
  for (const section of ["education", "certifications"] as const) {
    c[section].forEach((e, i) => block(e, "heading", e.text, section, i, c[section].length));
  }
  c.skills.forEach((g, i) =>
    block(g, "skills", [g.category, g.names.join(", ")].filter(Boolean).join(": "), "skills", i, c.skills.length),
  );
  return out;
}

export function headingText(e: ResumeEntry): string {
  return [e.title ?? e.name, e.employer ?? e.role].filter(Boolean).join(", ");
}

/** Lines under a heading that's gone or hidden aren't on the page either. */
export function shownRows(rows: DocRow[], isGone: (id: string) => boolean = () => false): DocRow[] {
  const off = new Set(rows.filter((r) => r.what === "heading" && (r.hidden || isGone(r.id))).map((r) => r.id));
  return rows.filter((r) => !isGone(r.id) && !r.hidden && !(r.parent && off.has(r.parent)));
}

export const needsCheck = (r: Pick<DocRow, "flagged" | "stale">) => r.flagged || r.stale;

const KIND_NAME = { resume: "Resume", cover_letter: "Cover letter" } as const;

/** The name the user gave it, or what it is and which job it's for. */
export function documentTitle(
  d: Pick<DocSummary, "kind" | "is_master" | "target_title" | "title"> & { target_company?: string },
): string {
  if (d.is_master || !d.target_title) return d.title || (d.is_master ? "Master resume" : KIND_NAME[d.kind]);
  const plain = `${KIND_NAME[d.kind]} for ${d.target_title}`;
  const full = d.target_company ? `${plain} at ${d.target_company}` : plain;
  return !d.title || d.title === full.slice(0, 200) ? plain : d.title;
}

/** Where something can be added to a document. */
export interface Place {
  value: string;
  label: string;
  section: Section;
  /** The role or project a line goes under. */
  parentId: string | null;
  /** The kinds of fact that go here. None means only the user's own words do. */
  kinds: Kind[];
  /** Own words are allowed here. */
  words: boolean;
}

export function places(doc: DocDetail): Place[] {
  if (!isResume(doc)) {
    return [{ value: "paragraphs", label: "A paragraph", section: "paragraphs", parentId: null, kinds: [], words: true }];
  }
  const c = doc.content;
  const under = (section: "experience" | "projects"): Place[] =>
    c[section].map((e) => ({
      value: `${section}:${e.fact_id}`,
      label: `A line under ${headingText(e)}`,
      section,
      parentId: e.fact_id,
      kinds: ["achievement", "responsibility"],
      words: true,
    }));
  const heading = (section: Section, label: string, kind: Kind): Place => ({
    value: section,
    label,
    section,
    parentId: null,
    kinds: [kind],
    words: false,
  });
  const summary: Place = {
    value: "summary",
    label: "A summary",
    section: "summary",
    parentId: null,
    kinds: [],
    words: true,
  };
  return [
    ...under("experience"),
    ...under("projects"),
    ...(c.summary ? [] : [summary]),
    heading("experience", "Another role", "role"),
    heading("projects", "Another project", "project"),
    heading("education", "Education", "education"),
    heading("certifications", "A certification", "certification"),
    heading("skills", "A skill", "skill"),
  ];
}

/** Verified facts that fit the place and aren't in the document yet. */
export function factsFor(place: Place, doc: DocDetail, entries: Entry[]): Entry[] {
  if (!isResume(doc)) return [];
  const c = doc.content;
  const used = new Set([
    ...[...c.experience, ...c.projects].flatMap((e) => [e.fact_id, ...e.bullets.flatMap((b) => b.fact_ids)]),
    ...[...c.education, ...c.certifications].map((e) => e.fact_id),
    ...c.skills.flatMap((g) => g.fact_ids),
  ]);
  return entries.filter(
    (e) =>
      e.usable &&
      place.kinds.includes(e.kind) &&
      !used.has(e.id) &&
      (place.parentId === null || e.parent_id === place.parentId),
  );
}

/** A second, independent AI pass over a draft (only fact-checked rewrites are applied). */
export interface Review {
  model?: string;
  summary?: string;
  changes?: { item_id: string; before: string; after: string; why: string }[];
  discarded?: { item_id: string; text: string; why: string; reason: string }[];
  missing?: { requirement: string; supported: boolean }[];
  error?: string;
}

export interface AtsCheck {
  format: "pdf" | "docx";
  pages: number;
  ok: boolean;
  flagged: number;
  checks: { id: string; ok: boolean; label: string; detail: string }[];
  keywords: { total: number; covered: string[]; could_add: string[]; gaps: string[]; score: number | null } | null;
  text: string;
}

export interface DocDetail extends DocSummary {
  content: (ResumeContent | LetterContent) & { review?: Review };
  sources: Record<string, string>;
}

export interface DiffOp {
  op: "same" | "added" | "removed";
  text: string;
}

export interface GenerateInput {
  kind: "resume" | "cover_letter";
  method: "rules" | "ai";
  posting_id?: string;
  application_id?: string;
}

export function isResume(d: DocDetail): d is DocDetail & { content: ResumeContent } {
  return d.kind === "resume";
}

export function docItems(d: DocDetail): DocItem[] {
  if (!isResume(d)) return (d.content as LetterContent).paragraphs;
  const c = d.content;
  return [...(c.summary ? [c.summary] : []), ...c.experience.flatMap((e) => e.bullets), ...c.projects.flatMap((p) => p.bullets)];
}

export const materialsKeys = {
  all: ["materials"] as const,
  list: (filter: string) => ["materials", "list", filter] as const,
  doc: (id: string) => ["materials", "doc", id] as const,
  diff: (id: string) => ["materials", "diff", id] as const,
};

export function useDocuments(filter: { posting_id?: string; application_id?: string } = {}) {
  const q = new URLSearchParams(filter as Record<string, string>).toString();
  return useQuery({
    queryKey: materialsKeys.list(q),
    queryFn: () => api<DocSummary[]>(`/materials/documents${q ? `?${q}` : ""}`),
  });
}

export function useDocument(id: string) {
  return useQuery({ queryKey: materialsKeys.doc(id), queryFn: () => api<DocDetail>(`/materials/documents/${id}`) });
}

export function useDiff(id: string, enabled: boolean) {
  return useQuery({
    queryKey: materialsKeys.diff(id),
    queryFn: () => api<{ ops: DiffOp[]; added: number; removed: number }>(`/materials/documents/${id}/diff`),
    enabled,
  });
}

export function useAtsCheck(id: string, format: "pdf" | "docx", enabled: boolean) {
  return useQuery({
    queryKey: ["materials", "ats", id, format],
    queryFn: () => api<AtsCheck>(`/materials/documents/${id}/ats-check?format=${format}`),
    enabled,
  });
}

export function exportUrl(id: string, format: "pdf" | "docx"): string {
  return `/api/v1/materials/documents/${id}/export?format=${format}`;
}

/**
 * Downloads a file and says when it can't. A plain link would save the error message as the file
 * when a line went out of date in the meantime.
 */
export function useExport() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function start(id: string, format: "pdf" | "docx") {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      // A line that was just removed must not be in the file.
      await flushUndo();
      const { blob, filename } = await apiDownload(`/materials/documents/${id}/export?format=${format}`, "GET");
      saveBlob(blob, filename);
    } catch (err) {
      setError(err);
      if (err instanceof ApiError && err.status === 409) void qc.invalidateQueries({ queryKey: materialsKeys.all });
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, start };
}

export function useMaterialsMutations() {
  const qc = useQueryClient();
  const onSuccess = () => qc.invalidateQueries({ queryKey: materialsKeys.all });
  const store = (doc: DocDetail) => {
    qc.setQueryData(materialsKeys.doc(doc.id), doc);
    void qc.invalidateQueries({ queryKey: ["materials", "list"] });
    void qc.invalidateQueries({ queryKey: materialsKeys.diff(doc.id) });
    void qc.invalidateQueries({ queryKey: ["materials", "ats", doc.id] });
  };
  return {
    generate: useMutation({
      mutationFn: (body: GenerateInput) => api<DocDetail>("/materials/documents", { method: "POST", body }),
      onSuccess: () => {
        void onSuccess();
        void qc.invalidateQueries({ queryKey: ["ai", "usage"] });
      },
    }),
    patchItem: useMutation({
      mutationFn: ({ docId, itemId, action, text }: { docId: string; itemId: string; action: ItemAction; text?: string }) =>
        api<DocDetail>(`/materials/documents/${docId}/items/${itemId}`, { method: "PATCH", body: { action, text: text ?? "" } }),
      onSuccess: store,
    }),
    addItem: useMutation({
      mutationFn: ({
        docId,
        ...body
      }: {
        docId: string;
        section: Section;
        parent_id?: string | null;
        text?: string;
        fact_id?: string;
      }) => api<DocDetail>(`/materials/documents/${docId}/items`, { method: "POST", body: { parent_id: null, ...body } }),
      onSuccess: store,
    }),
    moveItem: useMutation({
      mutationFn: ({ docId, itemId, direction }: { docId: string; itemId: string; direction: "up" | "down" }) =>
        api<DocDetail>(`/materials/documents/${docId}/items/${itemId}/move`, { method: "POST", body: { direction } }),
      onSuccess: store,
    }),
    review: useMutation({
      mutationFn: (id: string) => api<DocDetail>(`/materials/documents/${id}/review`, { method: "POST" }),
      onSuccess: (doc) => {
        store(doc);
        void qc.invalidateQueries({ queryKey: ["ai", "usage"] });
      },
    }),
    rename: useMutation({
      mutationFn: ({ id, title }: { id: string; title: string }) =>
        api<DocDetail>(`/materials/documents/${id}`, { method: "PATCH", body: { title } }),
      onSuccess: store,
    }),
    remove: useMutation({
      mutationFn: (id: string) => api<void>(`/materials/documents/${id}`, { method: "DELETE" }),
      onSuccess,
    }),
    attach: useMutation({
      mutationFn: async ({ id, format, application_id }: { id: string; format: "pdf" | "docx"; application_id?: string }) => {
        await flushUndo();
        return api<{ attachment_id: string; application_id: string; filename: string }>(`/materials/documents/${id}/attach`, {
          method: "POST",
          body: { format, ...(application_id ? { application_id } : {}) },
        });
      },
      onError: (err) => {
        if (err instanceof ApiError && err.status === 409) void onSuccess();
      },
      onSuccess: () => {
        void onSuccess();
        void qc.invalidateQueries({ queryKey: ["tracker"] });
      },
    }),
  };
}
