// SPDX-License-Identifier: Apache-2.0
import { useRef, useState, type FormEvent } from "react";
import { CloseIcon, PlusIcon } from "../../components/icons";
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
import { SetupHead } from "./SetupHead";

/** Jobs, Employers: how employer type and job details move the score, and your employer list. */
export function EmployersTab() {
  const scoring = useScoring();
  if (scoring.isPending) return <FullPageLoader />;
  if (scoring.isError) {
    return (
      <div className="page">
        <SetupHead />
        <Notice>{errorMessage(scoring.error)}</Notice>
      </div>
    );
  }
  return <EmployersForm initial={scoring.data} live={scoring.data} />;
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
  const [text, setText] = useState(String(value));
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
          value={text}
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
          onBlur={() => setText(String(value))}
      />
    </li>
  );
}

/** ``initial`` fills the form once; ``live`` is the latest saved state (for the notes). */
function EmployersForm({ initial, live }: { initial: Scoring; live: Scoring }) {
  const m = useDiscoveryMutations();
  const [weights, setWeights] = useState(initial.weights);
  const nextId = useRef(initial.employers.length);
  const [employers, setEmployers] = useState<(EmployerEntry & { id: number })[]>(() =>
    initial.employers.map((e, i) => ({ ...e, id: i })),
  );
  const [resets, setResets] = useState(0);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSector, setNewSector] = useState<Sector | "">("");
  const [addError, setAddError] = useState("");
  const [saved, setSaved] = useState(false);
  const [check, setCheck] = useState("");
  const [guess, setGuess] = useState<(SectorGuess & { name: string }) | null>(null);

  const changed = () => setSaved(false);
  const setWeight = (k: WeightKey, v: number) => {
    setWeights({ ...weights, [k]: v });
    changed();
  };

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
    setEmployers([...employers, { name, sector, id: nextId.current++ }]);
    setNewName("");
    setNewSector("");
    setAddError("");
    setAdding(false);
    changed();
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
      setEmployers(kept);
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
          <>
            {!atDefaults ? (
              <Button
                variant="ghost"
                onClick={() => {
                  setWeights({ ...initial.defaults });
                  setResets(resets + 1);
                  changed();
                }}
              >
                Reset to defaults
              </Button>
            ) : null}
            <Button busy={m.saveScoring.isPending} onClick={save}>
              Save scoring
            </Button>
          </>
        }
      />
      {m.saveScoring.error ? <Notice>{errorMessage(m.saveScoring.error)}</Notice> : null}
      {saved ? <Notice tone="success">Saved. Every job&apos;s score now uses these settings.</Notice> : null}

      <div className="with-side">
        <ul className="rows tight">
          {[...SECTORS, ...DETAIL_WEIGHTS].map((w) => (
            <WeightRow
              key={`${w.value}-${resets}`}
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
              <p className="muted small">Checked before the {live.builtin_count} employers CareerLine knows.</p>
            </div>
            {live.seeded && employers.length ? (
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
                        changed();
                      }}
                    />
                    <select
                      aria-label={`Type of ${e.name || "employer"}`}
                      value={e.sector}
                      onChange={(ev) => {
                        setEmployers(
                          employers.map((x, j) => (j === i ? { ...x, sector: ev.target.value as Sector } : x)),
                        );
                        changed();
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
                        changed();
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
    </div>
  );
}
