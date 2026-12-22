// SPDX-License-Identifier: Apache-2.0
import { useRef, useState, type FormEvent } from "react";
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

/** Jobs, Employers: how employer type and job details move the score, and your employer list. */
export function EmployersTab() {
  const scoring = useScoring();
  if (scoring.isPending) return <FullPageLoader />;
  if (scoring.isError) return <Notice>{errorMessage(scoring.error)}</Notice>;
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
    <li className="weight-row-v2">
      <div className="weight-meta">
        <label htmlFor={id} className="weight-label">
          {label}
        </label>
        <p className="field-hint" id={`${id}-hint`}>
          {hint}
          {value !== fallback ? ` Default ${signed(fallback)}.` : ""}
        </p>
      </div>
      <div className="weight-bar-track" aria-hidden="true">
        <span className="weight-bar-zero" />
        {value !== 0 ? (
          <span
            className={`weight-bar-fill${value > 0 ? " is-pos" : " is-neg"}`}
            style={{ left: `${leftPct}%`, width: `${pct}%` }}
          />
        ) : null}
      </div>
      <div className="weight-input">
        <input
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
      </div>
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
    <section className="stack" aria-label="Employers and scoring">
      <div className="today-grid">
        <div className="today-main">
          <div className="row-between" style={{ marginBottom: 8 }}>
            <div />
            <div className="row">
              {!atDefaults ? (
                <button
                  type="button"
                  className="link-btn small"
                  onClick={() => {
                    setWeights({ ...initial.defaults });
                    setResets(resets + 1);
                    changed();
                  }}
                >
                  Reset all to defaults
                </button>
              ) : null}
              <Button busy={m.saveScoring.isPending} onClick={save}>
                Save scoring settings
              </Button>
            </div>
          </div>

          {m.saveScoring.error ? <Notice>{errorMessage(m.saveScoring.error)}</Notice> : null}
          {saved ? <Notice tone="success">Saved. Every job&apos;s score now uses these settings.</Notice> : null}

          <ul className="weight-list-v2">
            {SECTORS.map((s) => (
              <WeightRow
                key={`${s.value}-${resets}`}
                id={`w-${s.value}`}
                label={s.label}
                hint={s.hint}
                value={weights[s.value]}
                fallback={initial.defaults[s.value]}
                onChange={(v) => setWeight(s.value, v)}
              />
            ))}
            {DETAIL_WEIGHTS.map((d) => (
              <WeightRow
                key={`${d.value}-${resets}`}
                id={`w-${d.value}`}
                label={d.label}
                hint={d.hint}
                value={weights[d.value]}
                fallback={initial.defaults[d.value]}
                onChange={(v) => setWeight(d.value, v)}
              />
            ))}
          </ul>
        </div>

        <aside className="today-rail">
          <div className="panel-box stack">
            <section className="stack-sm">
              <h3>Check a company</h3>
              <p className="muted small">See which type it gets, and why.</p>
              <form className="stack-sm" onSubmit={runCheck}>
                <Field label="Company name" value={check} maxLength={200} onChange={(e) => setCheck(e.target.value)} />
                <Button type="submit" variant="secondary" disabled={!check.trim()}>
                  Check
                </Button>
              </form>
              {guess ? (
                <p className="small" role="status">
                  <strong>{guess.name}</strong>: {sectorLabel(guess.sector)}, {guess.why}.
                </p>
              ) : null}
            </section>

            <section className="stack-sm" style={{ paddingTop: 18, borderTop: "1px solid var(--border)" }}>
              <h3>Your own list</h3>
              <p className="muted small">
                Checked before the {live.builtin_count} employers CareerLine knows.
              </p>
              {live.seeded && employers.length ? (
                <Notice tone="info">This list starts from your preferred companies. Check each type, then save to keep it.</Notice>
              ) : null}
              {employers.length ? (
                <div className="table-wrap">
                  <table className="data-table employer-table">
                    <thead>
                      <tr>
                        <th scope="col">Employer</th>
                        <th scope="col">Type</th>
                        <th scope="col">
                          <span className="sr-only">Remove</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {employers.map((e, i) => (
                        <tr key={e.id}>
                          <td>
                            <input
                              aria-label={`Employer name ${i + 1}`}
                              value={e.name}
                              maxLength={200}
                              onChange={(ev) => {
                                setEmployers(employers.map((x, j) => (j === i ? { ...x, name: ev.target.value } : x)));
                                changed();
                              }}
                            />
                          </td>
                          <td>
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
                          </td>
                          <td className="cell-action">
                            <button
                              type="button"
                              className="link-btn small"
                              aria-label={`Remove ${e.name || "this employer"}`}
                              onClick={() => {
                                setEmployers(employers.filter((_, j) => j !== i));
                                changed();
                              }}
                            >
                              Remove
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}

              <form className="stack-sm" onSubmit={add}>
                <Field
                  label="Employer name"
                  placeholder="City of Tacoma"
                  maxLength={200}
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
                <Button type="submit" variant="secondary" disabled={!newName.trim()} busy={m.classify.isPending && !guess}>
                  Add employer
                </Button>
              </form>
              {addError ? <p className="small text-danger">{addError}</p> : null}
            </section>
          </div>
        </aside>
      </div>
    </section>
  );
}
