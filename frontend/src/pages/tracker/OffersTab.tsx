// SPDX-License-Identifier: Apache-2.0
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { LoadError, StaleNotice } from "../../components/Load";
import { Menu } from "../../components/Menu";
import { Button, FullPageLoader, SlideDrawer } from "../../components/ui";
import {
  formatDate,
  formatMoney,
  sentenceCase,
  STAGE_LABEL,
  useOffers,
  useTrackerMutations,
  type Offer,
} from "../../lib/tracker";
import { OfferForm, type OfferField } from "./OfferForm";

interface Row {
  label: string;
  /** Empty when it isn't known yet. */
  value: (o: Offer) => ReactNode;
  /** Numeric score used to highlight the best offer in this row. */
  score?: (o: Offer) => number | null;
  better?: "high" | "low";
  /** Its field in the form, when it can be blank. */
  field?: OfferField;
}

const ROWS: Row[] = [
  {
    label: "Base pay",
    value: (o) => `${formatMoney(o.base_cents, o.currency)} ${o.base_period === "hour" ? "an hour" : "a year"}`,
  },
  {
    label: "Works out to, yearly",
    value: (o) => formatMoney(o.annual_cents, o.currency),
    score: (o) => o.annual_cents,
    better: "high",
  },
  {
    label: "Works out to, hourly",
    value: (o) => formatMoney(o.hourly_cents, o.currency),
    score: (o) => o.hourly_cents,
    better: "high",
  },
  { label: "Hours a week", value: (o) => o.hours_per_week },
  {
    label: "Bonus",
    value: (o) => [o.bonus_cents ? formatMoney(o.bonus_cents, o.currency) : "", o.bonus_notes].filter(Boolean).join(", "),
    field: "bonus",
  },
  {
    label: "Yearly total with bonus",
    value: (o) => formatMoney(o.total_annual_cents, o.currency),
    score: (o) => o.total_annual_cents,
    better: "high",
  },
  { label: "Stock or equity", value: (o) => o.equity_notes, field: "equity_notes" },
  {
    label: "Paid time off",
    value: (o) => (o.pto_days === null ? "" : `${o.pto_days} days`),
    score: (o) => o.pto_days,
    better: "high",
    field: "pto_days",
  },
  { label: "Schedule", value: (o) => o.schedule, field: "schedule" },
  {
    label: "Commute, one way",
    value: (o) => (o.commute_minutes === null ? "" : `${o.commute_minutes} minutes`),
    score: (o) => o.commute_minutes,
    better: "low",
    field: "commute_minutes",
  },
  { label: "Benefits", value: (o) => o.benefits_notes, field: "benefits_notes" },
  { label: "Growth path", value: (o) => o.growth_notes, field: "growth_notes" },
  { label: "Decide by", value: (o) => formatDate(o.deadline) },
];

/** Ids of the offers that are best for a row (ties all win). Empty if fewer than two scored. */
export function bestIds(offers: Offer[], row: Pick<Row, "score" | "better">): Set<string> {
  if (!row.score) return new Set();
  const scored = offers
    .map((o) => ({ id: o.id, s: row.score!(o) }))
    .filter((x): x is { id: string; s: number } => x.s !== null);
  if (scored.length < 2) return new Set();
  const target = row.better === "low" ? Math.min(...scored.map((x) => x.s)) : Math.max(...scored.map((x) => x.s));
  if (scored.every((x) => x.s === target)) return new Set();
  return new Set(scored.filter((x) => x.s === target).map((x) => x.id));
}

export function groupByCurrency(offers: Offer[]): [string, Offer[]][] {
  const map = new Map<string, Offer[]>();
  for (const o of offers) map.set(o.currency, [...(map.get(o.currency) ?? []), o]);
  return [...map.entries()];
}

/** What to ask about: everything on the offer that's still blank. */
export function blankFields(offer: Offer): { label: string; field: OfferField }[] {
  return ROWS.flatMap((r) => (r.field && r.value(offer) === "" ? [{ label: r.label, field: r.field }] : []));
}

export function OffersTab({ editing, onEdit }: { editing: string | null; onEdit: (id: string | null) => void }) {
  const offers = useOffers();
  const m = useTrackerMutations();
  const [focus, setFocus] = useState<OfferField | undefined>();
  if (offers.isPending) return <FullPageLoader />;
  if (!offers.data) return <LoadError error={offers.error} onRetry={offers.refetch} />;
  if (!offers.data.length) {
    return (
      <div className="empty">
        <p>No offers yet. When you get one, add it on the application&apos;s page and it shows up here.</p>
        <Link className="btn btn-secondary" to="/tracker/board">
          Open your applications
        </Link>
      </div>
    );
  }
  const open = offers.data.find((o) => o.id === editing);
  const close = () => {
    setFocus(undefined);
    onEdit(null);
  };
  return (
    <>
      <StaleNotice query={offers} />
      {offers.data.length === 1 ? (
        <SingleOffer
          offer={offers.data[0]!}
          onFill={(field) => {
            setFocus(field);
            onEdit(offers.data[0]!.id);
          }}
        />
      ) : (
        <Comparison offers={offers.data} onEdit={onEdit} />
      )}
      <SlideDrawer
        open={Boolean(open)}
        title="Edit offer"
        subtitle={open ? [open.application_title, open.company].filter(Boolean).join(", ") : undefined}
        onClose={close}
      >
        {open ? (
          <OfferForm
            applicationId={open.application_id}
            initial={open}
            defaultCurrency={open.currency}
            focus={focus}
            onCancel={close}
            onSubmit={(body) => m.saveOffer.mutateAsync({ applicationId: open.application_id, body })}
          />
        ) : null}
      </SlideDrawer>
    </>
  );
}

function SingleOffer({ offer: o, onFill }: { offer: Offer; onFill: (field: OfferField) => void }) {
  const blanks = blankFields(o);
  const shortBonus = !o.bonus_cents && o.bonus_notes.length > 0 && o.bonus_notes.length <= 14;
  const inHeadline = ["Base pay", "Works out to, yearly", "Works out to, hourly", "Hours a week"];
  const facts = ROWS.filter(
    (r) =>
      !inHeadline.includes(r.label) &&
      !(r.label === "Yearly total with bonus" && !o.bonus_cents) &&
      !(r.label === "Bonus" && (shortBonus || (o.bonus_cents && !o.bonus_notes))) &&
      r.value(o) !== "",
  );
  return (
    <div className="with-side">
      <section aria-label="Offer">
        <h2 className="offer-title">
          <Link to={`/tracker/applications/${o.application_id}`}>{o.application_title}</Link>
        </h2>
        <p className="muted">{o.company}</p>
        <div className="stats offer-stats">
          <div>
            <div className="big num">{formatMoney(o.annual_cents, o.currency)}</div>
            <div className="muted">a year</div>
          </div>
          <div>
            <div className="big num">{formatMoney(o.hourly_cents, o.currency)}</div>
            <div className="muted">an hour, at {o.hours_per_week} hours a week</div>
          </div>
          {o.bonus_cents || shortBonus ? (
            <div>
              <div className="big num">
                {o.bonus_cents ? formatMoney(o.bonus_cents, o.currency) : sentenceCase(o.bonus_notes)}
              </div>
              <div className="muted">yearly bonus</div>
            </div>
          ) : null}
        </div>
        <table className="data-table facts-table">
          <tbody>
            {facts.map((r) => (
              <tr key={r.label}>
                <th scope="row">{r.label}</th>
                <td>{r.value(o)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <aside className="stack">
        {blanks.length ? (
          <section className="next" aria-label="Ask before you decide">
            <h2>Ask before you decide</h2>
            <p>{blanks.length === 1 ? "This is" : "These are"} still blank on this offer.</p>
            <ul className="rows tight">
              {blanks.map((b) => (
                <li key={b.field}>
                  <span className="grow">{b.label}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Fill in ${b.label.toLowerCase()}`}
                    onClick={() => onFill(b.field)}
                  >
                    Fill in
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <section className="panel">
          <h2>Compare offers</h2>
          <p className="muted">When a second offer arrives, both show here side by side with the better value marked.</p>
        </section>
      </aside>
    </div>
  );
}

function Comparison({ offers, onEdit }: { offers: Offer[]; onEdit: (id: string) => void }) {
  const groups = groupByCurrency(offers);
  return (
    <section className="stack-lg" aria-label="Offers">
      {groups.map(([currency, list]) => (
        <div key={currency} className="table-wrap">
          <table className="data-table compare-table">
            {groups.length > 1 ? <caption>{currency}</caption> : null}
            <thead>
              <tr>
                <th scope="col">
                  <span className="sr-only">Detail</span>
                </th>
                {list.map((o) => (
                  <th key={o.id} scope="col">
                    <div className="row-between row-top">
                      <div>
                        <Link className="row-title" to={`/tracker/applications/${o.application_id}`}>
                          {o.application_title}
                        </Link>
                        <div className="small">
                          {[o.company, o.stage === "offer" ? "" : STAGE_LABEL[o.stage].toLowerCase()].filter(Boolean).join(", ")}
                        </div>
                      </div>
                      <Menu
                        label={`Edit the ${o.application_title} offer`}
                        items={[
                          { label: "Edit offer", onSelect: () => onEdit(o.id) },
                          { label: "Open application", to: `/tracker/applications/${o.application_id}` },
                        ]}
                      />
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROWS.filter((row) => list.some((o) => row.value(o) !== "")).map((row) => {
                const best = bestIds(list, row);
                return (
                  <tr key={row.label}>
                    <th scope="row">{row.label}</th>
                    {list.map((o) => (
                      <td key={o.id} className={best.has(o.id) ? "best" : undefined}>
                        {row.value(o) === "" ? <span className="muted">Not known yet</span> : row.value(o)}
                        {best.has(o.id) ? <span className="badge badge-ok">Better</span> : null}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
      <p className="muted small">
        Yearly and hourly figures use each offer&apos;s hours a week over 52 weeks.
        {groups.length > 1 ? " Offers in different currencies are compared separately." : ""}
      </p>
    </section>
  );
}
