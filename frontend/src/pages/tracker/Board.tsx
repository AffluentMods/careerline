// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState, type DragEvent } from "react";
import { Link } from "react-router-dom";
import { MoreIcon } from "../../components/icons";
import { Button, Notice } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import {
  addDays,
  CLOSED_STAGES,
  daysInStage,
  formatDate,
  formatDue,
  formatPay,
  groupByStage,
  localToday,
  OPEN_STAGES,
  STAGE_LABEL,
  STAGES,
  useTrackerMutations,
  type ApplicationSummary,
  type Stage,
} from "../../lib/tracker";

const DRAG_TYPE = "application/x-careerline-application";

/** Shown after a card moves to Applied: offer (never create) a follow-up reminder. */
export function FollowUpOffer({ app, onClose }: { app: { id: string; title: string }; onClose: () => void }) {
  const m = useTrackerMutations();
  const due = addDays(localToday(), 7);
  return (
    <div className="ask-box row-between" role="status" style={{ gap: 16 }}>
      <div>
        <strong>Moved &ldquo;{app.title}&rdquo; to Applied.</strong>
        <p className="muted small">Remind you to follow up on {formatDate(due)}?</p>
      </div>
      <div className="row">
        <Button
          variant="primary"
          size="sm"
          busy={m.addReminder.isPending}
          onClick={async () => {
            await m.addReminder.mutateAsync({
              title: `Follow up: ${app.title}`,
              kind: "follow_up",
              due_on: due,
              due_time: null,
              application_id: app.id,
            });
            onClose();
          }}
        >
          Add reminder
        </Button>
        <Button variant="ghost" size="sm" onClick={onClose}>
          No thanks
        </Button>
      </div>
    </div>
  );
}

export function useStageMove() {
  const m = useTrackerMutations();
  const [followUp, setFollowUp] = useState<{ id: string; title: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function move(app: Pick<ApplicationSummary, "id" | "title" | "stage">, stage: Stage) {
    if (app.stage === stage) return;
    setError(null);
    try {
      await m.moveStage.mutateAsync({ id: app.id, stage });
      setFollowUp(stage === "applied" ? { id: app.id, title: app.title } : null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return { move, followUp, clearFollowUp: () => setFollowUp(null), error };
}

export function MoveMenu({
  app,
  onMove,
}: {
  app: Pick<ApplicationSummary, "id" | "title" | "stage">;
  onMove: (stage: Stage) => void;
}) {
  return (
    <select
      className="move-menu"
      aria-label={`Move ${app.title} to`}
      value={app.stage}
      onChange={(e) => onMove(e.target.value as Stage)}
    >
      {STAGES.map((s) => (
        <option key={s} value={s}>
          {s === app.stage ? STAGE_LABEL[s] : `Move to ${STAGE_LABEL[s]}`}
        </option>
      ))}
    </select>
  );
}

function CardOverflowMenu({
  app,
  onMove,
}: {
  app: ApplicationSummary;
  onMove: (stage: Stage) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="card-menu-wrap" ref={ref}>
      <button
        type="button"
        className="card-menu-btn"
        aria-label={`Move ${app.title} to another stage`}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((v) => !v)}
      >
        <MoreIcon />
      </button>
      {open ? (
        <div className="dropdown-menu" role="menu" aria-label={`Move ${app.title} to`}>
          {STAGES.filter((s) => s !== app.stage).map((s) => (
            <button
              key={s}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onMove(s);
              }}
            >
              Move to {STAGE_LABEL[s]}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Card({ app, onMove }: { app: ApplicationSummary; onMove: (stage: Stage) => void }) {
  const today = localToday();
  const pay = formatPay(app);
  const days = daysInStage(app.stage_changed_at);
  const overdue = app.next_due && app.next_due.due_on <= today;
  const statusLine =
    app.stage === "applied" && days >= 10
      ? `Quiet for ${days} days`
      : app.stage === "applied" && app.applied_on
        ? `Applied ${days} days ago`
        : days > 0 && app.stage !== "saved"
          ? `${days}d in ${STAGE_LABEL[app.stage].toLowerCase()}`
          : "";

  return (
    <li
      className="board-card-v2"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, app.id);
        e.dataTransfer.effectAllowed = "move";
      }}
    >
      <div className="board-card-top">
        <Link to={`/tracker/applications/${app.id}`} className="board-card-title-v2">
          {app.title}
        </Link>
        <CardOverflowMenu app={app} onMove={onMove} />
      </div>
      {app.company ? <div className="board-card-company-v2">{app.company}</div> : null}
      {pay ? <div className="muted small" style={{ marginTop: 6 }}>{pay}</div> : null}
      {statusLine ? <div className="muted small">{statusLine}</div> : null}
      {app.next_due ? (
        <div className={`board-card-due-v2${overdue ? " is-due" : ""}`}>
          {app.next_due.title} · {formatDue(app.next_due, today)}
        </div>
      ) : null}
    </li>
  );
}

function Column({
  stage,
  apps,
  onDropApp,
  onMove,
}: {
  stage: Stage;
  apps: ApplicationSummary[];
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
      className={`board-col-v2${over ? " is-over" : ""}`}
      data-stage={stage}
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
      <h2 className="board-col-head-v2">
        <span>{STAGE_LABEL[stage]}</span>
        <span className="muted num">{apps.length}</span>
      </h2>
      <ul className="board-list-v2">
        {apps.map((a) => (
          <Card key={a.id} app={a} onMove={(s) => onMove(a, s)} />
        ))}
      </ul>
    </section>
  );
}

export function Board({ apps, showClosed = false }: { apps: ApplicationSummary[]; showClosed?: boolean }) {
  const { move, followUp, clearFollowUp, error } = useStageMove();
  const groups = groupByStage(apps);
  const byId = new Map(apps.map((a) => [a.id, a]));
  const closed = CLOSED_STAGES.flatMap((s) => groups[s]);
  const onDrop = (id: string, stage: Stage) => {
    const app = byId.get(id);
    if (app) void move(app, stage);
  };

  return (
    <div className="board-band">
      {followUp ? (
        <div style={{ marginBottom: 16 }}>
          <FollowUpOffer app={followUp} onClose={clearFollowUp} />
        </div>
      ) : null}
      {error ? (
        <div style={{ marginBottom: 16 }}>
          <Notice>{error}</Notice>
        </div>
      ) : null}

      <div className="board-grid-v2">
        {OPEN_STAGES.map((s) => (
          <Column key={s} stage={s} apps={groups[s]} onDropApp={onDrop} onMove={(a, st) => void move(a, st)} />
        ))}
      </div>

      {showClosed && closed.length > 0 ? (
        <section className="board-closed-sec" aria-label="Closed applications">
          <h2 className="board-col-head-v2" style={{ marginBottom: 12 }}>
            <span>Closed ({closed.length})</span>
            <span className="muted small">Accepted, rejected, and withdrawn</span>
          </h2>
          <ul className="board-closed-grid">
            {closed.map((a) => (
              <Card key={a.id} app={a} onMove={(st) => void move(a, st)} />
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
