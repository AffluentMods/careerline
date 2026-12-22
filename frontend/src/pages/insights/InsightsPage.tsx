// SPDX-License-Identifier: Apache-2.0
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { LoadError, StaleNotice } from "../../components/Load";
import { PageHead } from "../../components/PageHead";
import { FullPageLoader } from "../../components/ui";
import {
  days as fmtDays,
  insightSentence,
  niceTicks,
  percent,
  RANGES,
  shortDate,
  sourceSentence,
  useInsights,
  type Insights,
} from "../../lib/insights";
import { STAGE_LABEL } from "../../lib/tracker";

export function InsightsPage() {
  const [range, setRange] = useState("");
  const q = useInsights(range);
  const data = q.data;

  return (
    <div className="page">
      <PageHead
        inBar
        title="Insights"
        sub={data?.totals.applied ? insightSentence(data) : "How your applications are doing, from what you've tracked."}
        actions={
          <select
            className="insights-range"
            aria-label="Time range"
            value={range}
            onChange={(e) => setRange(e.target.value)}
          >
            {RANGES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        }
      />
      {q.isPending ? <FullPageLoader /> : null}
      {q.isError && !data ? <LoadError error={q.error} onRetry={q.refetch} /> : null}
      <StaleNotice query={q} />
      {data ? (
        <div className={q.isFetching && q.isPlaceholderData ? "refetching" : undefined}>
          {data.totals.applied === 0 ? (
            <div className="empty">
              <p>
                No applications {range ? "in this time range" : "yet"}. Insights fill in as you move applications from
                Saved to Applied and beyond.
              </p>
              <Link className="btn btn-secondary" to="/tracker">
                Open the tracker
              </Link>
            </div>
          ) : (
            <Report data={data} />
          )}
        </div>
      ) : null}
    </div>
  );
}

function Report({ data }: { data: Insights }) {
  const t = data.totals;
  const [, screens, interviews] = data.funnel;
  const bucket = (text: string) => text.replace(/\s*[\u2013\u2014]\s*/, " to ");
  return (
    <>
      <section className="stats insights-stats" aria-label="Summary">
        <Stat value={String(t.applied)} label="applied" />
        <Stat value={percent(data.response_rate)} label="heard back" />
        {data.median_days_to_response === null ? (
          <Stat value="None yet" label="replies with a date" />
        ) : (
          <Stat value={fmtDays(data.median_days_to_response)} label="typical wait for a reply" />
        )}
        <Stat value={String(t.offers)} label={t.offers === 1 ? "offer" : "offers"} />
      </section>

      <div className="insights-grid">
        <Chart
          title="Where applications stop"
          description={
            screens && interviews
              ? `${screens.count} of ${t.applied} got a first screen, and ${interviews.count} reached an interview.`
              : ""
          }
          table={
            <DataTable
              head={["Stage", "Applications", "From the stage before", "From applied"]}
              rows={data.funnel.map((s) => [
                STAGE_LABEL[s.stage],
                String(s.count),
                percent(s.rate_from_previous),
                percent(s.rate_from_applied),
              ])}
            />
          }
        >
          <Bars
            max={data.funnel[0]?.count ?? 0}
            items={data.funnel.map((s) => ({
              key: s.stage,
              label: STAGE_LABEL[s.stage],
              value: s.count,
              note: s.rate_from_previous === null ? undefined : `${percent(s.rate_from_previous)} of the stage before`,
            }))}
          />
        </Chart>

        <Chart title="Which sources answer" description={sourceSentence(data.sources)}>
          <DataTable
            stack
            head={["Source", "Applied", "Replied", "Got a screen", "Typical wait"]}
            rows={data.sources.map((s) => [
              s.source,
              String(s.applied),
              s.responded ? `${s.responded} (${percent(s.response_rate)})` : "0",
              String(s.positive),
              s.median_days_to_response === null ? "" : fmtDays(s.median_days_to_response),
            ])}
          />
        </Chart>
      </div>

      {t.quiet ? (
        <section className="next row-between insights-quiet">
          <div>
            <h2>
              {t.quiet} application{t.quiet === 1 ? " has" : "s have"} waited over {data.quiet_days} days
            </h2>
            <p>Follow up, or close {t.quiet === 1 ? "it" : "them"} so your pipeline stays accurate.</p>
          </div>
          <Link className="btn btn-primary" to="/tracker/agenda">
            Follow up
          </Link>
        </section>
      ) : null}

      <div className="insights-grid insights-more">
        <Chart
          title="Applications per week"
          description="The last 12 weeks, by the date you applied."
          table={
            <DataTable
              head={["Week of", "Applied"]}
              rows={data.weekly.map((w) => [shortDate(w.week_start), String(w.applied)])}
            />
          }
        >
          <Columns weeks={data.weekly} />
        </Chart>

        <Chart
          title="How long replies take"
          description="From applying to the first answer."
          table={
            <DataTable
              head={["Time", "Replies"]}
              rows={data.response_times.map((b) => [bucket(b.bucket), String(b.count)])}
            />
          }
        >
          {data.measured_responses ? (
            <Bars
              max={Math.max(...data.response_times.map((b) => b.count))}
              items={data.response_times.map((b) => ({ key: b.bucket, label: bucket(b.bucket), value: b.count }))}
            />
          ) : (
            <p className="muted">No replies with dates yet.</p>
          )}
        </Chart>
      </div>
      <p className="muted small insights-note">
        A reply is any answer from the employer: a screen, an interview, an offer, or a rejection. Withdrawing yourself
        doesn&apos;t count. Applications added straight into a later stage have no wait to measure.
      </p>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="big num">{value}</div>
      <div className="muted">{label}</div>
    </div>
  );
}

function Chart({
  title,
  description,
  children,
  table,
}: {
  title: string;
  description: string;
  children: ReactNode;
  table?: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  return (
    <section aria-label={title}>
      <header>
        <h2>{title}</h2>
        {table ? (
          <button type="button" className="link-btn small" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>
            {asTable ? "Show chart" : "Show table"}
          </button>
        ) : null}
      </header>
      <p className="muted">{description}</p>
      {asTable && table ? table : children}
    </section>
  );
}

/** `stack` turns each row into a small block on a phone, for tables too wide to fit there. */
function DataTable({ head, rows, stack }: { head: string[]; rows: string[][]; stack?: boolean }) {
  return (
    <div className="table-wrap">
      <table className={`data-table${stack ? " labeled" : ""}`}>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={h} scope="col" className={i ? "num-col" : undefined}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r[0]}>
              {r.map((cell, i) =>
                i === 0 ? (
                  <th key={i} scope="row">
                    {cell}
                  </th>
                ) : (
                  <td key={i} className="num-col" data-label={head[i]}>
                    {cell || (stack ? <span className="phone-only">None yet</span> : null)}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Horizontal bars on one baseline, in one color. The value sits at the bar's tip. */
function Bars({ items, max }: { items: { key: string; label: string; value: number; note?: string }[]; max: number }) {
  return (
    <ul className="bars">
      {items.map((it) => {
        const name = `${it.label}: ${it.value}${it.note ? `, ${it.note}` : ""}`;
        return (
          <li key={it.key} className="bar-row" tabIndex={0} aria-label={name} title={name}>
            <span>{it.label}</span>
            <span className="bar-track">
              {it.value > 0 ? (
                <span className="bar-fill" style={{ width: `${Math.max((it.value / max) * 90, 1.5)}%` }} />
              ) : null}
              <strong className="num">{it.value}</strong>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Weekly column chart: one series, so no legend; the latest and the busiest weeks are labeled. */
function Columns({ weeks }: { weeks: Insights["weekly"] }) {
  const [hover, setHover] = useState<number | null>(null);
  const tipId = useId();
  const max = Math.max(...weeks.map((w) => w.applied), 0);
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1] || 1;
  const W = 560;
  const H = 180;
  const left = 28;
  const bottom = 22;
  const plotW = W - left - 4;
  const plotH = H - bottom - 8;
  const band = plotW / weeks.length;
  const barW = Math.min(24, band - 6);
  const busiest = weeks.reduce((best, w, i) => (w.applied > (weeks[best]?.applied ?? 0) ? i : best), 0);
  const hovered = hover === null ? undefined : weeks[hover];
  const y = (v: number) => 8 + plotH - (v / top) * plotH;

  return (
    <div className="columns-chart" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Applications per week, last 12 weeks">
        {ticks.map((t) => (
          <g key={t}>
            <line className="grid" x1={left} x2={W - 4} y1={y(t)} y2={y(t)} />
            <text className="tick" x={left - 6} y={y(t) + 4} textAnchor="end">
              {t}
            </text>
          </g>
        ))}
        {weeks.map((w, i) => {
          const x = left + i * band + (band - barW) / 2;
          const h = (w.applied / top) * plotH;
          const label = `Week of ${shortDate(w.week_start)}: ${w.applied} applied`;
          const showValue = w.applied > 0 && (i === busiest || i === weeks.length - 1);
          return (
            <g
              key={w.week_start}
              tabIndex={0}
              role="img"
              aria-label={label}
              aria-describedby={hover === i ? tipId : undefined}
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              className={hover === i ? "col hovered" : "col"}
            >
              {/* Hit area: the whole band, not just the painted bar. */}
              <rect x={left + i * band} y={8} width={band} height={plotH} fill="transparent" />
              {h > 0 ? (
                <path
                  className="col-fill"
                  d={columnPath(x, y(w.applied), barW, h)}
                />
              ) : null}
              {showValue ? (
                <text className="col-value" x={x + barW / 2} y={y(w.applied) - 5} textAnchor="middle">
                  {w.applied}
                </text>
              ) : null}
              {i % 2 === weeks.length % 2 ? (
                <text className="tick" x={x + barW / 2} y={H - 6} textAnchor="middle">
                  {shortDate(w.week_start)}
                </text>
              ) : null}
            </g>
          );
        })}
        <line className="baseline" x1={left} x2={W - 4} y1={y(0)} y2={y(0)} />
      </svg>
      {hover !== null && hovered ? (
        <div
          id={tipId}
          role="tooltip"
          className="chart-tip"
          style={{ left: `${((left + hover * band + band / 2) / W) * 100}%` }}
        >
          <strong>{hovered.applied}</strong> applied
          <span className="muted small">Week of {shortDate(hovered.week_start)}</span>
        </div>
      ) : null}
    </div>
  );
}

/** A column with a 4px rounded top and a square base. */
function columnPath(x: number, top: number, w: number, h: number): string {
  const r = Math.min(4, w / 2, h);
  const base = top + h;
  return `M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${base} Z`;
}
