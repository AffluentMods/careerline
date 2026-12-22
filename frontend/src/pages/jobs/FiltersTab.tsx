// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { Button, Field, FullPageLoader, Notice, SelectField } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { CLEARANCE_LABEL, SHIFT_OPTIONS, splitList, useDiscoveryMutations, useFilters, type Filters } from "../../lib/discovery";
import { centsToInput, parseMoney } from "../../lib/tracker";

export function FiltersTab() {
  const filters = useFilters();
  if (filters.isPending) return <FullPageLoader />;
  if (filters.isError) return <Notice>{errorMessage(filters.error)}</Notice>;
  return <FiltersForm initial={filters.data} />;
}

function yearlyHint(hourlyText: string): string {
  const parsed = parseMoney(hourlyText);
  if (!parsed || Number.isNaN(parsed)) return "";
  const annual = Math.round((parsed / 100) * 2080);
  return `About $${Math.round(annual / 1000)}K a year`;
}

function FiltersForm({ initial }: { initial: Filters }) {
  const m = useDiscoveryMutations();
  const [f, setF] = useState<Filters>(initial);
  const [text, setText] = useState({
    locations: initial.locations.join(", "),
    exclude: initial.exclude_keywords.join(", "),
    require: initial.require_keywords.join(", "),
    preferred: initial.preferred_companies.join(", "),
    blocked: initial.blocked_companies.join(", "),
    minPay: centsToInput(initial.min_hourly_cents),
    target: centsToInput(initial.target_hourly_cents),
    lat: initial.home_lat?.toString() ?? "",
    lon: initial.home_lon?.toString() ?? "",
    radius: initial.radius_miles?.toString() ?? "",
  });
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => {
    setSaved(false);
    setF((cur) => ({ ...cur, [k]: v }));
  };
  const setT = (k: keyof typeof text) => (v: string) => {
    setSaved(false);
    setText((cur) => ({ ...cur, [k]: v }));
  };

  function cycleShift(value: string) {
    const wanted = f.shifts_wanted.includes(value);
    const excluded = f.shifts_excluded.includes(value);
    if (!wanted && !excluded) {
      setF((cur) => ({ ...cur, shifts_wanted: [...cur.shifts_wanted, value] }));
    } else if (wanted) {
      setF((cur) => ({
        ...cur,
        shifts_wanted: cur.shifts_wanted.filter((x) => x !== value),
        shifts_excluded: [...cur.shifts_excluded, value],
      }));
    } else {
      setF((cur) => ({
        ...cur,
        shifts_excluded: cur.shifts_excluded.filter((x) => x !== value),
      }));
    }
    setSaved(false);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const minPay = parseMoney(text.minPay);
    const target = parseMoney(text.target);
    if (Number.isNaN(minPay) || Number.isNaN(target)) return setError("Pay must be a number, like 50 or 52.50.");
    const num = (v: string) => (v.trim() === "" ? null : Number(v));
    const lat = num(text.lat);
    const lon = num(text.lon);
    const radius = num(text.radius);
    if ([lat, lon, radius].some((n) => n !== null && Number.isNaN(n))) return setError("Coordinates and radius must be numbers.");
    setError(null);
    try {
      await m.saveFilters.mutateAsync({
        ...f,
        locations: splitList(text.locations),
        exclude_keywords: splitList(text.exclude),
        require_keywords: splitList(text.require),
        preferred_companies: splitList(text.preferred),
        blocked_companies: splitList(text.blocked),
        min_hourly_cents: minPay,
        target_hourly_cents: target,
        home_lat: lat,
        home_lon: lon,
        radius_miles: radius === null ? null : Math.round(radius),
      });
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      <div className="set-row">
        <div className="set-label">
          <h3>Where</h3>
          <p className="muted small">Jobs with no location still show.</p>
        </div>
        <div className="stack">
          <div className="chip-row" role="group" aria-label="Work modes">
            {(
              [
                ["remote_ok", "Remote"],
                ["hybrid_ok", "Hybrid"],
                ["onsite_ok", "On-site"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={f[key]}
                className={`chip-toggle${f[key] ? " is-on" : ""}`}
                onClick={() => set(key, !f[key])}
              >
                {f[key] ? "✓ " : ""}
                {label}
              </button>
            ))}
          </div>

          <Field
            label="Cities or regions"
            placeholder="Tukwila, Seattle"
            value={text.locations}
            onChange={(e) => setT("locations")(e.target.value)}
          />

          <details className="advanced-box" open={Boolean(text.lat || text.lon || text.radius)}>
            <summary className="small muted">Advanced: distance from coordinates</summary>
            <div className="form-grid" style={{ marginTop: 12 }}>
              <Field label="Home latitude" inputMode="decimal" value={text.lat} onChange={(e) => setT("lat")(e.target.value)} />
              <Field label="Home longitude" inputMode="decimal" value={text.lon} onChange={(e) => setT("lon")(e.target.value)} />
              <Field
                label="Radius in miles"
                inputMode="numeric"
                value={text.radius}
                hint="Used when a posting includes coordinates"
                onChange={(e) => setT("radius")(e.target.value)}
              />
            </div>
          </details>
        </div>
      </div>

      <div className="set-row">
        <div className="set-label">
          <h3>Pay per hour</h3>
          <p className="muted small">Yearly pay is converted at 2,080 hours.</p>
        </div>
        <div className="stack">
          <div className="form-grid">
            <Field
              label="Least you'd take"
              inputMode="decimal"
              value={text.minPay}
              hint={yearlyHint(text.minPay) || "Optional"}
              onChange={(e) => setT("minPay")(e.target.value)}
            />
            <Field
              label="What you want"
              inputMode="decimal"
              value={text.target}
              hint={yearlyHint(text.target) || "Shown next to each posting's pay"}
              onChange={(e) => setT("target")(e.target.value)}
            />
          </div>
          <div className="row-between">
            <span className="row-title">Hide jobs that don&apos;t post pay</span>
            <button
              type="button"
              role="switch"
              aria-checked={f.hide_unpaid_postings}
              aria-label="Hide jobs that don't post pay"
              className={`toggle-sw${f.hide_unpaid_postings ? " is-on" : ""}`}
              onClick={() => set("hide_unpaid_postings", !f.hide_unpaid_postings)}
            >
              <span className="toggle-thumb" />
            </button>
          </div>
        </div>
      </div>

      <div className="set-row">
        <div className="set-label">
          <h3>Shifts</h3>
          <p className="muted small">Tap once to want it, twice to rule it out.</p>
        </div>
        <div className="chip-row" role="group" aria-label="Shifts">
          {SHIFT_OPTIONS.map((s) => {
            const wanted = f.shifts_wanted.includes(s.value);
            const excluded = f.shifts_excluded.includes(s.value);
            return (
              <button
                key={s.value}
                type="button"
                className={`chip-toggle${wanted ? " is-on" : ""}${excluded ? " is-off" : ""}`}
                aria-label={`${s.label}: ${wanted ? "wanted" : excluded ? "excluded" : "any"}`}
                onClick={() => cycleShift(s.value)}
              >
                {wanted ? "✓ " : excluded ? "✕ " : ""}
                {s.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="set-row">
        <div className="set-label">
          <h3>Words, companies, clearance</h3>
          <p className="muted small">Separate with commas.</p>
        </div>
        <div className="stack">
          <div className="form-grid">
            <Field
              label="Hide jobs that mention"
              placeholder="commission only"
              value={text.exclude}
              onChange={(e) => setT("exclude")(e.target.value)}
            />
            <Field
              label="Hide these companies"
              value={text.blocked}
              onChange={(e) => setT("blocked")(e.target.value)}
            />
            <Field
              label="Show these companies first"
              value={text.preferred}
              onChange={(e) => setT("preferred")(e.target.value)}
            />
            <SelectField
              label="Security clearance you hold"
              value={f.clearance_held}
              options={Object.entries(CLEARANCE_LABEL).map(([value, label]) => ({ value, label }))}
              onChange={(e) => set("clearance_held", e.target.value as Filters["clearance_held"])}
            />
          </div>
          <Field
            label="Only jobs mentioning one of (optional)"
            value={text.require}
            onChange={(e) => setT("require")(e.target.value)}
          />
        </div>
      </div>

      {error ? <Notice>{error}</Notice> : null}
      {saved ? <Notice tone="success">Filters saved.</Notice> : null}
      <div className="row">
        <Button type="submit" busy={m.saveFilters.isPending}>
          Save filters
        </Button>
      </div>
    </form>
  );
}
