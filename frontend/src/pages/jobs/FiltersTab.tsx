// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState, type FormEvent } from "react";
import { CheckIcon, CloseIcon } from "../../components/icons";
import { Button, Field, FullPageLoader, Notice, SelectField, SettingRow, Switch } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { CLEARANCE_LABEL, SHIFT_OPTIONS, splitList, useDiscoveryMutations, useFilters, type Filters } from "../../lib/discovery";
import { centsToInput, parseMoney } from "../../lib/tracker";
import { findZip, zipAt } from "../../lib/zips";
import { SetupHead } from "./SetupHead";

export function FiltersTab() {
  const filters = useFilters();
  if (filters.isPending) return <FullPageLoader />;
  if (filters.isError) {
    return (
      <div className="page">
        <SetupHead />
        <Notice>{errorMessage(filters.error)}</Notice>
      </div>
    );
  }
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
    zip: "",
    lat: initial.home_lat?.toString() ?? "",
    lon: initial.home_lon?.toString() ?? "",
    radius: initial.radius_miles?.toString() ?? "",
  });
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);

  // Only the point is saved, so work out which ZIP code it was. A point typed by hand shows under Advanced.
  const { home_lat, home_lon } = initial;
  useEffect(() => {
    if (home_lat === null || home_lon === null) return;
    let gone = false;
    zipAt({ lat: home_lat, lon: home_lon })
      .catch(() => null)
      .then((zip) => {
        if (gone) return;
        if (!zip) return setAdvanced(true);
        // Leave it alone if home was edited while the list loaded.
        setText((cur) =>
          cur.zip || cur.lat !== String(home_lat) || cur.lon !== String(home_lon) ? cur : { ...cur, zip },
        );
      });
    return () => {
      gone = true;
    };
  }, [home_lat, home_lon]);

  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => {
    setSaved(false);
    setF((cur) => ({ ...cur, [k]: v }));
  };
  const setT = (k: keyof typeof text) => (v: string) => {
    setSaved(false);
    setText((cur) => ({ ...cur, [k]: v }));
  };

  /** The ZIP code and the coordinates are two ways to say the same thing, so changing one clears the other. */
  const setHome = (change: Partial<Record<"zip" | "lat" | "lon", string>>) => {
    setSaved(false);
    setText((cur) => ("zip" in change ? { ...cur, lat: "", lon: "", ...change } : { ...cur, zip: "", ...change }));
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
    let lat = num(text.lat);
    let lon = num(text.lon);
    const radius = num(text.radius);
    if ([lat, lon, radius].some((n) => n !== null && Number.isNaN(n))) return setError("Coordinates and radius must be numbers.");
    if ((lat === null) !== (lon === null)) return setError("Enter both the latitude and the longitude, or neither.");
    setError(null);
    try {
      if (text.zip.trim()) {
        const home = await findZip(text.zip);
        if (!home) return setError("That ZIP code isn't in the list. Try one nearby, or enter coordinates under Advanced.");
        ({ lat, lon } = home);
        setText((cur) => ({ ...cur, lat: String(home.lat), lon: String(home.lon) }));
      }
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
    <div className="page">
      <SetupHead
        sub="Jobs that don't pass move to Filtered out, with the reason. Nothing is deleted."
        actions={
          <Button type="submit" form="job-filters" busy={m.saveFilters.isPending}>
            Save filters
          </Button>
        }
      />
      {error ? <Notice>{error}</Notice> : null}
      {saved ? <Notice tone="success">Filters saved.</Notice> : null}
      <form id="job-filters" className="settings-form" onSubmit={submit}>
        <SettingRow title="Where" hint="Jobs with no location still show.">
          <div className="chips" role="group" aria-label="Work modes">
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
                className={`chip${f[key] ? " is-on" : ""}`}
                onClick={() => set(key, !f[key])}
              >
                {f[key] ? <CheckIcon /> : null}
                {label}
              </button>
            ))}
          </div>
          <div className="where-grid">
            <Field
              label="Cities or regions"
              placeholder="Tukwila, Seattle"
              value={text.locations}
              onChange={(e) => setT("locations")(e.target.value)}
            />
            <Field
              label="Home ZIP code"
              inputMode="numeric"
              autoComplete="postal-code"
              maxLength={10}
              placeholder="98188"
              value={text.zip}
              onChange={(e) => setHome({ zip: e.target.value })}
            />
            <Field
              label="Miles"
              inputMode="numeric"
              placeholder="Any"
              value={text.radius}
              onChange={(e) => setT("radius")(e.target.value)}
            />
          </div>
          <p className="muted small">
            Miles are measured from home when a job gives its exact spot. Other jobs go by your cities or regions.
          </p>
          <details open={advanced} onToggle={(e) => setAdvanced(e.currentTarget.open)}>
            <summary>Advanced: use coordinates instead</summary>
            <div className="form-grid details-body">
              <Field
                label="Home latitude"
                inputMode="decimal"
                value={text.lat}
                onChange={(e) => setHome({ lat: e.target.value })}
              />
              <Field
                label="Home longitude"
                inputMode="decimal"
                value={text.lon}
                onChange={(e) => setHome({ lon: e.target.value })}
              />
            </div>
          </details>
        </SettingRow>

        <SettingRow title="Pay per hour" hint="Yearly pay is converted at 2,080 hours.">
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
              hint={yearlyHint(text.target) || "Compared with each job's pay"}
              onChange={(e) => setT("target")(e.target.value)}
            />
          </div>
          <Switch
            label="Hide jobs that don't post pay"
            checked={f.hide_unpaid_postings}
            onChange={(v) => set("hide_unpaid_postings", v)}
          />
        </SettingRow>

        <SettingRow title="Shifts" hint="Tap once to want it, twice to rule it out.">
          <div className="chips" role="group" aria-label="Shifts">
            {SHIFT_OPTIONS.map((s) => {
              const wanted = f.shifts_wanted.includes(s.value);
              const excluded = f.shifts_excluded.includes(s.value);
              return (
                <button
                  key={s.value}
                  type="button"
                  className={`chip${wanted ? " is-on" : ""}${excluded ? " is-off" : ""}`}
                  aria-label={`${s.label}: ${wanted ? "wanted" : excluded ? "ruled out" : "any"}`}
                  onClick={() => cycleShift(s.value)}
                >
                  {wanted ? <CheckIcon /> : excluded ? <CloseIcon /> : null}
                  {s.label}
                </button>
              );
            })}
          </div>
        </SettingRow>

        <SettingRow title="Words, companies, clearance" hint="Separate with commas.">
          <div className="form-grid">
            <Field
              label="Hide jobs that mention"
              placeholder="commission only"
              value={text.exclude}
              onChange={(e) => setT("exclude")(e.target.value)}
            />
            <Field
              label="Only show jobs that mention one of"
              value={text.require}
              onChange={(e) => setT("require")(e.target.value)}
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
        </SettingRow>
      </form>
    </div>
  );
}
