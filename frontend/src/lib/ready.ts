// SPDX-License-Identifier: Apache-2.0
/** What's ready for one job: its resume, its cover letter and its interview questions. */
import { useNavigate } from "react-router-dom";
import { useAiSettings } from "./ai";
import { useInterviewMutations, usePreps } from "./assistant";
import { useDocuments, useMaterialsMutations, type DocSummary } from "./materials";
import { formatAgoTime } from "./tracker";

export type ReadyKey = "resume" | "cover_letter" | "prep";
type Method = "rules" | "ai";

export interface ReadyItem {
  key: ReadyKey;
  name: string;
  /** Where the newest one opens, when there is one. */
  to: string | null;
  detail: string;
  /** Everything made so far, newest first. */
  versions: { to: string; label: string }[];
  busy: boolean;
  make: (method: Method) => Promise<void>;
}

function docDetail(d: DocSummary): string {
  const state = d.stale || d.stale_count
    ? "your vault changed since"
    : d.flagged
      ? `${d.flagged} line${d.flagged === 1 ? "" : "s"} to check`
      : "every line backed";
  const version = d.version_label ? `Version ${d.version_label}, made` : "Made";
  return `${version} ${formatAgoTime(d.created_at)}, ${state}`;
}

export function useReady(target: { postingId?: string; applicationId?: string }) {
  const filter = target.postingId ? { posting_id: target.postingId } : { application_id: target.applicationId ?? "" };
  const docs = useDocuments(filter);
  const preps = usePreps(filter);
  const ai = useAiSettings();
  const materials = useMaterialsMutations();
  const interview = useInterviewMutations();
  const navigate = useNavigate();

  async function makeDoc(kind: "resume" | "cover_letter", method: Method) {
    try {
      const doc = await materials.generate.mutateAsync({ kind, method, ...filter });
      navigate(`/materials/${doc.id}`);
    } catch {
      // returned as `error`
    }
  }
  async function makePrep(method: Method) {
    try {
      const prep = await interview.createPrep.mutateAsync({ method, ...filter });
      navigate(`/interview/${prep.id}`);
    } catch {
      // returned as `error`
    }
  }

  const docItem = (kind: "resume" | "cover_letter", name: string): ReadyItem => {
    const made = (docs.data ?? [])
      .filter((d) => d.kind === kind)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return {
      key: kind,
      name,
      to: made[0] ? `/materials/${made[0].id}` : null,
      detail: made[0] ? docDetail(made[0]) : "Not started",
      versions: made.map((d) => ({
        to: `/materials/${d.id}`,
        label: [
          d.version_label ? `Version ${d.version_label}, ${formatAgoTime(d.created_at)}` : `${name} from ${formatAgoTime(d.created_at)}`,
          d.method === "ai" ? "written with AI" : "",
        ]
          .filter(Boolean)
          .join(", "),
      })),
      busy: materials.generate.isPending && materials.generate.variables?.kind === kind,
      make: (method) => makeDoc(kind, method),
    };
  };
  const prepped = [...(preps.data ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at));

  const items: ReadyItem[] = [
    docItem("resume", "Resume"),
    docItem("cover_letter", "Cover letter"),
    {
      key: "prep",
      name: "Interview prep",
      to: prepped[0] ? `/interview/${prepped[0].id}` : null,
      detail: prepped[0]
        ? `${prepped[0].questions.length} likely question${prepped[0].questions.length === 1 ? "" : "s"}`
        : "Not started",
      versions: prepped.map((p) => ({
        to: `/interview/${p.id}`,
        label: `${p.questions.length} questions from ${formatAgoTime(p.created_at)}${p.method === "ai" ? ", written with AI" : ""}`,
      })),
      busy: interview.createPrep.isPending,
      make: makePrep,
    },
  ];
  return {
    items,
    pending: docs.isPending || preps.isPending,
    aiOn: Boolean(ai.data && ai.data.provider !== "none"),
    error: docs.error ?? preps.error ?? materials.generate.error ?? interview.createPrep.error,
  };
}
