// SPDX-License-Identifier: Apache-2.0
import { useRef, useState, type FormEvent } from "react";
import { Button, Card, Field, FullPageLoader, Notice, SelectField } from "../../components/ui";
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
  // What's typed ("-" or "" on the way to a number) is kept as text; only whole numbers
  // reach the form. The parent remounts this row (key) when it resets the values.
  const [text, setText] = useState(String(value));
  return (
    <li className="weight-row">
      <div>
        <label htmlFor={id} className="weight-label">
          {label}
        </label>
        <p className="field-hint" id={`${id}-hint`}>
          {hint}
          {value !== fallback ? ` Default ${signed(fallback)}.` : ""}
        </p>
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
        <span className="muted small">points</span>
      </div>
    </li>
  );
}

/** ``initial`` fills the form once; ``live`` is the latest saved state (for the notes). */
function EmployersForm({ initial, live }: { initial: Scoring; live: Scoring }) {
  const m = useDiscoveryMutations();
  const [weights, setWeights] = useState(initial.weights);
  // Each row keeps a stable id, so editing a name doesn't remount its input.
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
      <p className="muted">
        Points added to each job&apos;s fit score. Stable public and regulated employers rank higher, agency contracts
        lower. Every change is listed on the job&apos;s page.
      </p>

      <Card
        title="Employer type"
        actions={
          atDefaults ? null : (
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
          )
        }
      >
        <ul className="weight-list">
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
        </ul>
      </Card>

      <Card title="Job details" description="Found in the posting's text.">
        <ul className="weight-list">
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
      </Card>

      <Card
        title="Your employers"
        description={`Your list is checked first. Other companies are matched against ${live.builtin_count} known employers, then words in the name ("County", "Credit Union", "Staffing"), then the posting text. Anything else counts as a private company.`}
      >
        <div className="stack-sm">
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
          ) : (
            <p className="muted small">
              No employers of your own yet. Add the ones you care about, or any the built-in list gets wrong.
            </p>
          )}
          <form className="add-employer" onSubmit={add}>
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
        </div>
      </Card>

      <Card title="Check a company" description="See which type a company gets, and why. Uses your list as it was last saved.">
        <form className="add-employer check-company" onSubmit={runCheck}>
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
      </Card>

      {m.saveScoring.error ? <Notice>{errorMessage(m.saveScoring.error)}</Notice> : null}
      {saved ? <Notice tone="success">Saved. Every job&apos;s score now uses these settings.</Notice> : null}
      <div>
        <Button busy={m.saveScoring.isPending} onClick={save}>
          Save scoring settings
        </Button>
      </div>
    </section>
  );
}
