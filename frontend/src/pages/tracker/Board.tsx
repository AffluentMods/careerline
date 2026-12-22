// SPDX-License-Identifier: Apache-2.0
import { useQueryClient } from "@tanstack/react-query";
import { useState, type DragEvent } from "react";
import { Link } from "react-router-dom";
import { ChevronDownIcon } from "../../components/icons";
import { Menu, type MenuItem } from "../../components/Menu";
import { useToast } from "../../components/Toast";
import { Button, Notice } from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import { useQuiet } from "../../lib/followups";
import type { DocSummary } from "../../lib/materials";
import {
  addDays,
  CLOSED_STAGES,
  dueInWords,
  isPressing,
  formatAgo,
  formatPay,
  groupByStage,
  localToday,
  nextStepLine,
  OPEN_STAGES,
  STAGE_LABEL,
  STAGES,
  useTrackerMutations,
  type ApplicationSummary,
  type Stage,
} from "../../lib/tracker";
import { usePhone } from "../../lib/useWide";
import { SentCopies } from "./SentCopies";

const DRAG_TYPE = "application/x-careerline-application";

type Movable = Pick<ApplicationSummary, "id" | "title" | "stage">;

/** Shown after a job moves to Applied: offer (never create) a follow-up reminder. */
export function FollowUpOffer({ app, onClose }: { app: { id: string; title: string }; onClose: () => void }) {
  const m = useTrackerMutations();
  const due = addDays(localToday(), 7);
  return (
    <div className="ask row-between ask-gap" role="status">
      <div>
        <strong>Moved &ldquo;{app.title}&rdquo; to Applied.</strong>
        <p>Remind you to follow up on {dueInWords({ due_on: due, due_time: null })}?</p>
        {m.addReminder.error ? <p className="text-danger">{errorMessage(m.addReminder.error)}</p> : null}
      </div>
      <div className="row">
        <Button
          size="sm"
          busy={m.addReminder.isPending}
          onClick={() =>
            m.addReminder.mutate(
              {
                title: `Follow up: ${app.title}`,
                kind: "follow_up",
                due_on: due,
                due_time: null,
                application_id: app.id,
              },
              { onSuccess: onClose },
            )
          }
        >
          Add reminder
        </Button>
        <Button variant="secondary" size="sm" onClick={onClose}>
          No thanks
        </Button>
      </div>
    </div>
  );
}

export function useStageMove() {
  const m = useTrackerMutations();
  const qc = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState<{ app: Movable; docs: DocSummary[] } | null>(null);
  const [followUp, setFollowUp] = useState<{ id: string; title: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function moveNow(app: Movable, stage: Stage, documentIds: string[] = []) {
    await m.moveStage.mutateAsync({ id: app.id, stage, documentIds });
    if (stage === "applied") setFollowUp({ id: app.id, title: app.title });
    else {
      setFollowUp(null);
      toast.push(`"${app.title}" is now in ${STAGE_LABEL[stage]}`);
    }
  }

  /** What was written for this job. Nothing when it can't be loaded: that mustn't stop the move. */
  async function documentsFor(id: string): Promise<DocSummary[]> {
    try {
      const docs = await qc.fetchQuery({
        queryKey: ["materials", "list", `application_id=${id}`],
        queryFn: () => api<DocSummary[]>(`/materials/documents?application_id=${id}`),
        retry: false,
      });
      return Array.isArray(docs) ? docs : [];
    } catch {
      return [];
    }
  }

  async function move(app: Movable, stage: Stage) {
    if (app.stage === stage) return;
    setError(null);
    try {
      if (stage === "applied" && app.stage === "saved") {
        const docs = await documentsFor(app.id);
        if (docs.length) {
          setAsking({ app, docs });
          return;
        }
      }
      await moveNow(app, stage);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const notes = (
    <>
      {followUp ? <FollowUpOffer app={followUp} onClose={() => setFollowUp(null)} /> : null}
      {error ? <Notice>{error}</Notice> : null}
      {asking ? (
        <SentCopies
          title={asking.app.title}
          docs={asking.docs}
          onMove={async (ids) => {
            await moveNow(asking.app, "applied", ids);
            setAsking(null);
          }}
          onClose={() => setAsking(null)}
        />
      ) : null}
    </>
  );
  return { move, notes };
}

export function stageItems(app: Movable, onMove: (stage: Stage) => void): MenuItem[] {
  return STAGES.filter((s) => s !== app.stage).map((s) => ({
    label: `Move to ${STAGE_LABEL[s]}`,
    onSelect: () => onMove(s),
  }));
}

/** Moves a job to another stage without dragging. Shows a button with words when it has any inside. */
export function MoveMenu({
  app,
  onMove,
  button,
}: {
  app: Movable;
  onMove: (stage: Stage) => void;
  button?: boolean;
}) {
  return (
    <Menu
      label={`Move stage: ${app.title}`}
      items={stageItems(app, onMove)}
      className={button ? "btn btn-secondary" : "icon-btn"}
    >
      {button ? (
        <>
          Move stage
          <ChevronDownIcon />
        </>
      ) : undefined}
    </Menu>
  );
}

/** "Quiet for 44 days", or when it was sent. Empty when there's nothing worth saying. */
export function statusLine(app: ApplicationSummary, quietDays: number | undefined): string {
  if (quietDays) return `Quiet for ${quietDays} days`;
  if (app.stage === "applied" && app.applied_on) return `Applied ${formatAgo(app.applied_on)}`;
  if (CLOSED_STAGES.includes(app.stage)) return `${STAGE_LABEL[app.stage]} ${formatAgo(app.stage_changed_at)}`;
  return "";
}

function useQuietDays(): Map<string, number> {
  const quiet = useQuiet();
  return new Map((quiet.data ?? []).map((q) => [q.application_id, q.days_quiet]));
}

function BoardCard({ app, quiet, onMove }: { app: ApplicationSummary; quiet?: number; onMove: (stage: Stage) => void }) {
  const today = localToday();
  const pay = formatPay(app);
  const status = statusLine(app, quiet);
  return (
    <li
      className="board-card"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, app.id);
        e.dataTransfer.effectAllowed = "move";
      }}
    >
      <div className="board-card-top">
        <h3>
          <Link to={`/tracker/applications/${app.id}`}>{app.title}</Link>
        </h3>
        <MoveMenu app={app} onMove={onMove} />
      </div>
      {app.company ? <div>{app.company}</div> : null}
      {pay ? <div className="muted small">{pay}</div> : null}
      {status ? <div className="muted small">{status}</div> : null}
      {app.next_due ? (
        <div className={`board-due small${isPressing(app.next_due, today) ? " due" : ""}`}>
          {nextStepLine(app.next_due, today)}
        </div>
      ) : null}
    </li>
  );
}

function Column({
  stage,
  apps,
  quiet,
  onDropApp,
  onMove,
}: {
  stage: Stage;
  apps: ApplicationSummary[];
  quiet: Map<string, number>;
  onDropApp: (id: string, stage: Stage) => void;
  onMove: (app: ApplicationSummary, stage: Stage) => void;
}) {
  const [over, setOver] = useState(false);
  const accept = (e: DragEvent) => {
    if (e.dataTransfer.types.includes(DRAG_TYPE)) {
      e.preventDefault();
      setOver(true);
    }
  };
  return (
    <section
      className={`board-col${over ? " is-over" : ""}`}
      aria-label={STAGE_LABEL[stage]}
      onDragOver={accept}
      onDragEnter={accept}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const id = e.dataTransfer.getData(DRAG_TYPE);
        if (id) onDropApp(id, stage);
      }}
    >
      <div className="row-between board-col-head">
        <h2>{STAGE_LABEL[stage]}</h2>
        <span className="muted num">{apps.length}</span>
      </div>
      <ul className="stack-sm">
        {apps.map((a) => (
          <BoardCard key={a.id} app={a} quiet={quiet.get(a.id)} onMove={(s) => onMove(a, s)} />
        ))}
      </ul>
    </section>
  );
}

/** The phone's version: every open job in one list, the closest to a decision first. */
function StageList({
  groups,
  closed,
  quiet,
  onMove,
}: {
  groups: Record<Stage, ApplicationSummary[]>;
  closed: ApplicationSummary[];
  quiet: Map<string, number>;
  onMove: (app: ApplicationSummary, stage: Stage) => void;
}) {
  const today = localToday();
  const row = (a: ApplicationSummary) => {
    const status = a.next_due ? nextStepLine(a.next_due, today) : statusLine(a, quiet.get(a.id));
    return (
      <li key={a.id}>
        <div className="grow">
          <Link className="row-title" to={`/tracker/applications/${a.id}`}>
            {a.title}
          </Link>
          <div className="muted small">{a.company}</div>
          {status ? (
            <div className={`small${a.next_due && isPressing(a.next_due, today) ? " due" : ""}`}>{status}</div>
          ) : null}
        </div>
        <MoveMenu app={a} onMove={(s) => onMove(a, s)} />
      </li>
    );
  };
  return (
    <>
      {[...OPEN_STAGES]
        .reverse()
        .filter((s) => groups[s].length)
        .map((s) => (
          <section key={s} aria-label={STAGE_LABEL[s]}>
            <div className="stage-band row-between">
              <h2>{STAGE_LABEL[s]}</h2>
              <span className="num">{groups[s].length}</span>
            </div>
            <ul className="rows tight">{groups[s].map(row)}</ul>
          </section>
        ))}
      {closed.length ? (
        <details className="closed-fold">
          <summary>{closed.length} closed</summary>
          <ul className="rows tight">{closed.map(row)}</ul>
        </details>
      ) : null}
    </>
  );
}

export function Board({ apps, showClosed = false }: { apps: ApplicationSummary[]; showClosed?: boolean }) {
  const { move, notes } = useStageMove();
  const quiet = useQuietDays();
  const phone = usePhone();
  const groups = groupByStage(apps);
  const closed = CLOSED_STAGES.flatMap((s) => groups[s]);
  const onMove = (a: ApplicationSummary, s: Stage) => void move(a, s);

  if (phone) {
    return (
      <>
        {notes}
        <StageList groups={groups} closed={closed} quiet={quiet} onMove={onMove} />
      </>
    );
  }
  return (
    <div className="band">
      {notes}
      <div className="board">
        {OPEN_STAGES.map((s) => (
          <Column
            key={s}
            stage={s}
            apps={groups[s]}
            quiet={quiet}
            onDropApp={(id, stage) => {
              const app = apps.find((a) => a.id === id);
              if (app) void move(app, stage);
            }}
            onMove={onMove}
          />
        ))}
      </div>
      {showClosed && closed.length ? (
        <section className="board-closed" aria-label="Closed applications">
          <h2>Closed</h2>
          <ul>
            {closed.map((a) => (
              <BoardCard key={a.id} app={a} onMove={(s) => onMove(a, s)} />
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
