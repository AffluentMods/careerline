// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent, type ReactNode } from "react";
import { DraftNotice, SaveBar } from "../../components/FormExtras";
import { CloseIcon, PlusIcon } from "../../components/icons";
import { LoadError, StaleNotice } from "../../components/Load";
import { Button, Field, FullPageLoader, Notice, SelectField } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import {
  DETAIL_WEIGHTS,
  SECTORS,
  sectorLabel,
  signed,
  useDiscoveryMutations,
  useScoring,
  type EmployerEntry,
  type Scoring,
  type Sector,
  type SectorGuess,
  type WeightKey,
} from "../../lib/discovery";
import { useDraft } from "../../lib/drafts";
import { SetupHead } from "./SetupHead";

/** Jobs, Employers: how employer type and job details move the score, and your employer list. */
export function EmployersTab() {
  const scoring = useScoring();
  if (scoring.isPending) return <FullPageLoader />;
  if (!scoring.data) {
    return (
      <div className="page">
        <SetupHead />
        <LoadError error={scoring.error} onRetry={scoring.refetch} />
      </div>
    );
  }
  return <EmployersForm initial={scoring.data} notice={<StaleNotice query={scoring} />} />;
}

function WeightRow({
  id,
  label,
  hint,
  value,
  fallback,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  value: number;
  fallback: number;
  onChange: (v: number) => void;
}) {
  // Half-typed numbers like "-" stay in the box until it's left.
  const [text, setText] = useState<string | null>(null);
  const pct = Math.min(50, Math.round((Math.abs(value) / 20) * 50));
  const leftPct = value >= 0 ? 50 : 50 - pct;

  return (
    <li>
      <div className="grow">
        <label htmlFor={id} className="row-title">
          {label}
        </label>
        <p className="muted small" id={`${id}-hint`}>
          {hint}
          {value !== fallback ? ` Default ${signed(fallback)}.` : ""}
        </p>
      </div>
      <div className="weight-bar wide-only" aria-hidden="true">
        {value !== 0 ? (
          <span className={value > 0 ? undefined : "is-minus"} style={{ left: `${leftPct}%`, width: `${pct}%` }} />
        ) : null}
      </div>
      <input
        className="weight-input num"
        id={id}
        type="text"
        inputMode="numeric"
        aria-describedby={`${id}-hint`}
        value={text ?? String(value)}
        onChange={(e) => {
          const raw = e.target.value.replace(/[^\d-]/g, "").slice(0, 3);
          if (/^-?\d+$/.test(raw)) {
            const n = Math.max(-30, Math.min(30, Number(raw)));
            setText(String(n) === raw.replace(/^(-?)0+(?=\d)/, "$1") ? raw : String(n));
            onChange(n);
          } else {
            setText(raw);
          }
        }}
        onBlur={() => setText(null)}
      />
    </li>
  );
}

type ListedEmployer = EmployerEntry & { id: number };

function EmployersForm({ initial, notice }: { initial: Scoring; notice: ReactNode }) {
  const m = useDiscoveryMutations();
  const draft = useDraft<{ weights: Scoring["weights"]; employers: ListedEmployer[] }>("scoring", {
    weights: initial.weights,
    employers: initial.employers.map((e, i) => ({ ...e, id: i })),
  });
  const { weights, employers } = draft.value;
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSector, setNewSector] = useState<Sector | "">("");
  const [addError, setAddError] = useState("");
  const [saved, setSaved] = useState(false);
  const [check, setCheck] = useState("");
  const [guess, setGuess] = useState<(SectorGuess & { name: string }) | null>(null);

  const setWeights = (next: Scoring["weights"]) => {
    setSaved(false);
    draft.set((now) => ({ ...now, weights: next }));
  };
  const setEmployers = (next: ListedEmployer[]) => {
    setSaved(false);
    draft.set((now) => ({ ...now, employers: next }));
  };
  const setWeight = (k: WeightKey, v: number) => setWeights({ ...weights, [k]: v });

  async function add(e: FormEvent) {
    e.preventDefault();
    const name = newName.trim().replace(/\s+/g, " ");
    if (!name) return;
    if (employers.some((x) => x.name.toLowerCase() === name.toLowerCase())) {
      setAddError(`${name} is already on your list.`);
      return;
    }
    let sector = newSector;
    if (!sector) {
      try {
        sector = (await m.classify.mutateAsync(name)).sector;
      } catch {
        sector = "private";
      }
    }
    setEmployers([...employers, { name, sector, id: Math.max(-1, ...employers.map((x) => x.id)) + 1 }]);
    setNewName("");
    setNewSector("");
    setAddError("");
    setAdding(false);
  }

  async function runCheck(e: FormEvent) {
    e.preventDefault();
    const name = check.trim();
    if (!name) return;
    try {
      const g = await m.classify.mutateAsync(name);
      setGuess({ ...g, name });
    } catch {
      setGuess(null);
    }
  }

  async function save() {
    try {
      const kept = employers
        .map((e) => ({ ...e, name: e.name.trim().replace(/\s+/g, " ") }))
        .filter((e) => e.name);
      await m.saveScoring.mutateAsync({ weights, employers: kept.map(({ name, sector }) => ({ name, sector })) });
      draft.done();
      setSaved(true);
    } catch {
      // shown below
    }
  }

  const atDefaults = Object.entries(initial.defaults).every(([k, v]) => weights[k as WeightKey] === v);

  return (
    <div className="page">
      <SetupHead
        sub="Points added to each job's fit score. Every change is listed on the job."
        actions={
          !atDefaults ? (
              <Button
                variant="ghost"
                onClick={() => {
                  setWeights({ ...initial.defaults });
                }}
              >
                Reset to defaults
              </Button>
          ) : undefined
        }
      />
      {notice}
      <DraftNotice draft={draft} />

      <div className="with-side">
        <ul className="rows tight">
          {[...SECTORS, ...DETAIL_WEIGHTS].map((w) => (
            <WeightRow
              key={w.value}
              id={`w-${w.value}`}
              label={w.label}
              hint={w.hint}
              value={weights[w.value]}
              fallback={initial.defaults[w.value]}
              onChange={(v) => setWeight(w.value, v)}
            />
          ))}
        </ul>

        <aside className="panel" aria-label="Employers">
          <section className="stack">
            <div>
              <h2>Check a company</h2>
              <p className="muted small">See which type it gets, and why.</p>
            </div>
            <form className="stack" onSubmit={runCheck}>
              <Field label="Company name" value={check} maxLength={200} onChange={(e) => setCheck(e.target.value)} />
              <div>
                <Button type="submit" variant="secondary" disabled={!check.trim()}>
                  Check company
                </Button>
              </div>
            </form>
            {guess ? (
              <p role="status">
                <strong>{guess.name}</strong>: {sectorLabel(guess.sector)}, {guess.why}.
              </p>
            ) : null}
          </section>

          <section className="sec stack">
            <div>
              <h2>Your own list</h2>
              <p className="muted small">Checked before the {initial.builtin_count} employers CareerLine knows.</p>
            </div>
            {initial.seeded && employers.length ? (
              <Notice tone="info">
                This list starts from your preferred companies. Check each type, then save to keep it.
              </Notice>
            ) : null}
            {employers.length ? (
              <ul className="stack-sm">
                {employers.map((e, i) => (
                  <li key={e.id} className="employer-row">
                    <input
                      aria-label={`Employer name ${i + 1}`}
                      value={e.name}
                      maxLength={200}
                      onChange={(ev) => {
                        setEmployers(employers.map((x, j) => (j === i ? { ...x, name: ev.target.value } : x)));
                      }}
                    />
                    <select
                      aria-label={`Type of ${e.name || "employer"}`}
                      value={e.sector}
                      onChange={(ev) => {
                        setEmployers(
                          employers.map((x, j) => (j === i ? { ...x, sector: ev.target.value as Sector } : x)),
                        );
                      }}
                    >
                      {SECTORS.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Remove ${e.name || "this employer"}`}
                      title="Remove"
                      onClick={() => {
                        setEmployers(employers.filter((_, j) => j !== i));
                      }}
                    >
                      <CloseIcon />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {adding ? (
              <form className="stack" onSubmit={add}>
                <Field
                  label="Employer name"
                  placeholder="City of Tacoma"
                  maxLength={200}
                  autoFocus
                  value={newName}
                  onChange={(e) => {
                    setNewName(e.target.value);
                    setAddError("");
                  }}
                />
                <SelectField
                  label="Type"
                  value={newSector}
                  placeholder="Guess from the name"
                  options={SECTORS.map((s) => ({ value: s.value, label: s.label }))}
                  onChange={(e) => setNewSector(e.target.value as Sector | "")}
                />
                {addError ? <p className="small text-danger">{addError}</p> : null}
                <div className="row">
                  <Button
                    type="submit"
                    variant="secondary"
                    disabled={!newName.trim()}
                    busy={m.classify.isPending && m.classify.variables !== check.trim()}
                  >
                    Add employer
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <div>
                <Button variant="secondary" onClick={() => setAdding(true)}>
                  <PlusIcon />
                  Add an employer
                </Button>
              </div>
            )}
          </section>
        </aside>
      </div>
      {m.saveScoring.error ? <Notice>{errorMessage(m.saveScoring.error)}</Notice> : null}
      <SaveBar
        label="Save scoring"
        dirty={draft.dirty}
        busy={m.saveScoring.isPending}
        saved={saved ? "Saved. Every job's score now uses these settings." : null}
        onSave={() => void save()}
        onDiscard={draft.reset}
      />
    </div>
  );
}
