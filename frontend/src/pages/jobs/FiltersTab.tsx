// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { DraftNotice, SaveBar } from "../../components/FormExtras";
import { CheckIcon } from "../../components/icons";
import { LoadError, StaleNotice } from "../../components/Load";
import { Field, FullPageLoader, Notice, Segmented, SelectField, SettingRow, Switch } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { CLEARANCE_LABEL, SHIFT_OPTIONS, splitList, useDiscoveryMutations, useFilters, type Filters } from "../../lib/discovery";
import { useDraft } from "../../lib/drafts";
import { centsToInput, parseMoney } from "../../lib/tracker";
import { findZip, zipAt } from "../../lib/zips";
import { SetupHead } from "./SetupHead";

export function FiltersTab() {
  const filters = useFilters();
  if (filters.isPending) return <FullPageLoader />;
  if (!filters.data) {
    return (
      <div className="page">
        <SetupHead />
        <LoadError error={filters.error} onRetry={filters.refetch} />
      </div>
    );
  }
  return <FiltersForm initial={filters.data} notice={<StaleNotice query={filters} />} />;
}

function yearlyHint(hourlyText: string): string {
  const parsed = parseMoney(hourlyText);
  if (!parsed || Number.isNaN(parsed)) return "";
  const annual = Math.round((parsed / 100) * 2080);
  return `About $${Math.round(annual / 1000)}K a year`;
}

/** The filters as they're typed: lists as text, and home as one thing, since a ZIP code is a point too. */
interface FiltersFormValues {
  modes: Pick<Filters, "remote_ok" | "hybrid_ok" | "onsite_ok">;
  hideUnpaid: boolean;
  shifts: Pick<Filters, "shifts_wanted" | "shifts_excluded">;
  clearance: Filters["clearance_held"];
  locations: string;
  exclude: string;
  require: string;
  preferred: string;
  blocked: string;
  minPay: string;
  target: string;
  radius: string;
  home: { zip: string; lat: string; lon: string };
}

function toForm(f: Filters, zip: string): FiltersFormValues {
  return {
    modes: { remote_ok: f.remote_ok, hybrid_ok: f.hybrid_ok, onsite_ok: f.onsite_ok },
    hideUnpaid: f.hide_unpaid_postings,
    shifts: { shifts_wanted: f.shifts_wanted, shifts_excluded: f.shifts_excluded },
    clearance: f.clearance_held,
    locations: f.locations.join(", "),
    exclude: f.exclude_keywords.join(", "),
    require: f.require_keywords.join(", "),
    preferred: f.preferred_companies.join(", "),
    blocked: f.blocked_companies.join(", "),
    minPay: centsToInput(f.min_hourly_cents),
    target: centsToInput(f.target_hourly_cents),
    radius: f.radius_miles?.toString() ?? "",
    home: { zip, lat: f.home_lat?.toString() ?? "", lon: f.home_lon?.toString() ?? "" },
  };
}

type ShiftChoice = "any" | "want" | "hide";
const SHIFT_CHOICES: { value: ShiftChoice; label: string }[] = [
  { value: "any", label: "Any" },
  { value: "want", label: "Want" },
  { value: "hide", label: "Hide" },
];

function FiltersForm({ initial, notice }: { initial: Filters; notice: ReactNode }) {
  const m = useDiscoveryMutations();
  const { home_lat, home_lon } = initial;
  const point = `${home_lat} ${home_lon}`;
  const [known, setKnown] = useState({ point: "", zip: "" });
  const draft = useDraft("filters", toForm(initial, known.point === point ? known.zip : ""));
  const f = draft.value;
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);

  // Only the point is saved, so work out which ZIP code it was. A point typed by hand shows under Advanced.
  useEffect(() => {
    if (home_lat === null || home_lon === null) return;
    let gone = false;
    zipAt({ lat: home_lat, lon: home_lon })
      .catch(() => null)
      .then((zip) => {
        if (gone) return;
        if (zip) setKnown({ point: `${home_lat} ${home_lon}`, zip });
        else setAdvanced(true);
      });
    return () => {
      gone = true;
    };
  }, [home_lat, home_lon]);

  const set = (change: Partial<FiltersFormValues>) => {
    setSaved(false);
    draft.set((now) => ({ ...now, ...change }));
  };

  const shiftChoice = (value: string): ShiftChoice =>
    f.shifts.shifts_wanted.includes(value) ? "want" : f.shifts.shifts_excluded.includes(value) ? "hide" : "any";
  function setShift(value: string, choice: ShiftChoice) {
    const wanted = f.shifts.shifts_wanted.filter((x) => x !== value);
    const excluded = f.shifts.shifts_excluded.filter((x) => x !== value);
    set({
      shifts: {
        shifts_wanted: choice === "want" ? [...wanted, value] : wanted,
        shifts_excluded: choice === "hide" ? [...excluded, value] : excluded,
      },
    });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const minPay = parseMoney(f.minPay);
    const target = parseMoney(f.target);
    if (Number.isNaN(minPay) || Number.isNaN(target)) return setError("Pay must be a number, like 50 or 52.50.");
    const num = (v: string) => (v.trim() === "" ? null : Number(v));
    let lat = num(f.home.lat);
    let lon = num(f.home.lon);
    const radius = num(f.radius);
    if ([lat, lon, radius].some((n) => n !== null && Number.isNaN(n))) return setError("Coordinates and radius must be numbers.");
    if ((lat === null) !== (lon === null)) return setError("Enter both the latitude and the longitude, or neither.");
    setError(null);
    try {
      if (f.home.zip.trim()) {
        const home = await findZip(f.home.zip);
        if (!home) return setError("That ZIP code isn't in the list. Try one nearby, or enter coordinates under Advanced.");
        ({ lat, lon } = home);
        setKnown({ point: `${home.lat} ${home.lon}`, zip: f.home.zip.trim().slice(0, 5) });
      }
      await m.saveFilters.mutateAsync({
        ...initial,
        ...f.modes,
        ...f.shifts,
        hide_unpaid_postings: f.hideUnpaid,
        clearance_held: f.clearance,
        locations: splitList(f.locations),
        exclude_keywords: splitList(f.exclude),
        require_keywords: splitList(f.require),
        preferred_companies: splitList(f.preferred),
        blocked_companies: splitList(f.blocked),
        min_hourly_cents: minPay,
        target_hourly_cents: target,
        home_lat: lat,
        home_lon: lon,
        radius_miles: radius === null ? null : Math.round(radius),
      });
      draft.done();
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="page">
      <SetupHead sub="Jobs that don't pass move to Filtered out, with the reason. Nothing is deleted." />
      {notice}
      <DraftNotice draft={draft} />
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
                aria-pressed={f.modes[key]}
                className={`chip${f.modes[key] ? " is-on" : ""}`}
                onClick={() => set({ modes: { ...f.modes, [key]: !f.modes[key] } })}
              >
                {f.modes[key] ? <CheckIcon /> : null}
                {label}
              </button>
            ))}
          </div>
          <div className="where-grid">
            <Field
              label="Cities or regions"
              placeholder="Tukwila, Seattle"
              value={f.locations}
              onChange={(e) => set({ locations: e.target.value })}
            />
            <Field
              label="Home ZIP code"
              inputMode="numeric"
              autoComplete="postal-code"
              maxLength={10}
              placeholder="98188"
              value={f.home.zip}
              onChange={(e) => set({ home: { zip: e.target.value, lat: "", lon: "" } })}
            />
            <Field
              label="Miles"
              inputMode="numeric"
              placeholder="Any"
              value={f.radius}
              onChange={(e) => set({ radius: e.target.value })}
            />
          </div>
          <p className="muted small">
            Miles are measured from home to the job&apos;s city. Jobs whose place isn&apos;t clear go by your cities or
            regions.
          </p>
          <details open={advanced} onToggle={(e) => setAdvanced(e.currentTarget.open)}>
            <summary>Advanced: use coordinates instead</summary>
            <div className="form-grid details-body">
              <Field
                label="Home latitude"
                inputMode="decimal"
                value={f.home.lat}
                onChange={(e) => set({ home: { ...f.home, zip: "", lat: e.target.value } })}
              />
              <Field
                label="Home longitude"
                inputMode="decimal"
                value={f.home.lon}
                onChange={(e) => set({ home: { ...f.home, zip: "", lon: e.target.value } })}
              />
            </div>
          </details>
        </SettingRow>

        <SettingRow title="Pay per hour" hint="Yearly pay is converted at 2,080 hours.">
          <div className="form-grid">
            <Field
              label="Least you'd take"
              inputMode="decimal"
              value={f.minPay}
              hint={yearlyHint(f.minPay) || "Optional"}
              onChange={(e) => set({ minPay: e.target.value })}
            />
            <Field
              label="What you want"
              inputMode="decimal"
              value={f.target}
              hint={yearlyHint(f.target) || "Compared with each job's pay"}
              onChange={(e) => set({ target: e.target.value })}
            />
          </div>
          <Switch
            label="Hide jobs that don't post pay"
            checked={f.hideUnpaid}
            onChange={(hideUnpaid) => set({ hideUnpaid })}
          />
        </SettingRow>

        <SettingRow title="Shifts" hint="Want puts those jobs first. Hide moves them to Filtered out.">
          <div className="seg-list">
            {SHIFT_OPTIONS.map((s) => (
              <Segmented
                key={s.value}
                legend={s.label}
                value={shiftChoice(s.value)}
                options={SHIFT_CHOICES}
                onChange={(choice) => setShift(s.value, choice)}
              />
            ))}
          </div>
        </SettingRow>

        <SettingRow title="Words, companies, clearance" hint="Separate with commas.">
          <div className="form-grid">
            <Field
              label="Hide jobs that mention"
              placeholder="commission only"
              value={f.exclude}
              onChange={(e) => set({ exclude: e.target.value })}
            />
            <Field
              label="Only show jobs that mention one of"
              value={f.require}
              onChange={(e) => set({ require: e.target.value })}
            />
            <Field
              label="Hide these companies"
              value={f.blocked}
              onChange={(e) => set({ blocked: e.target.value })}
            />
            <Field
              label="Show these companies first"
              value={f.preferred}
              onChange={(e) => set({ preferred: e.target.value })}
            />
            <SelectField
              label="Security clearance you hold"
              value={f.clearance}
              options={Object.entries(CLEARANCE_LABEL).map(([value, label]) => ({ value, label }))}
              onChange={(e) => set({ clearance: e.target.value as Filters["clearance_held"] })}
            />
          </div>
        </SettingRow>
        {error ? <Notice>{error}</Notice> : null}
        <SaveBar
          label="Save filters"
          dirty={draft.dirty}
          busy={m.saveFilters.isPending}
          saved={saved ? "Filters saved." : null}
          onDiscard={() => {
            draft.reset();
            setError(null);
          }}
        />
      </form>
    </div>
  );
}
