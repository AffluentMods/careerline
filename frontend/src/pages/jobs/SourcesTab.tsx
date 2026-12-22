// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { PlusIcon } from "../../components/icons";
import { Button, Checkbox, Field, FullPageLoader, Notice, SelectField, SlideDrawer } from "../../components/ui";
import { errorMessage, fieldErrors } from "../../lib/api";
import {
  ADAPTER_GROUPS,
  useAdapters,
  useDiscoveryMutations,
  useSources,
  type Adapter,
  type FieldSpec,
  type Source,
} from "../../lib/discovery";

type Values = Record<string, string | boolean | string[]>;

/** Form values -> config/secret objects (numbers parsed, blanks left out). */
export function toPayload(fields: FieldSpec[], values: Values): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = values[f.name];
    if (f.type === "checkbox") {
      out[f.name] = Boolean(v);
    } else if (f.type === "multiselect") {
      if (Array.isArray(v) && v.length) out[f.name] = v;
    } else if (typeof v === "string" && v.trim() !== "") {
      out[f.name] = f.type === "number" ? Number(v) : v.trim();
    }
  }
  return out;
}

function fromConfig(fields: FieldSpec[], config: Record<string, unknown>): Values {
  const out: Values = {};
  for (const f of fields) {
    const v = config[f.name] ?? f.default;
    if (f.type === "multiselect") out[f.name] = Array.isArray(v) ? v.map(String) : [...(f.options ?? [])];
    else out[f.name] = f.type === "checkbox" ? Boolean(v) : v === undefined || v === null ? "" : String(v);
  }
  return out;
}

const SITE_LABEL: Record<string, string> = {
  linkedin: "LinkedIn",
  indeed: "Indeed",
  glassdoor: "Glassdoor",
  ziprecruiter: "ZipRecruiter",
  monster: "Monster",
  governmentjobs: "GovernmentJobs (NEOGOV)",
  workday: "Workday career sites",
  microsoft: "Microsoft Careers",
  usajobs: "USAJOBS",
};

function SpecFields({
  fields,
  values,
  onChange,
  errors,
  keepSecretHint,
}: {
  fields: FieldSpec[];
  values: Values;
  onChange: (name: string, value: string | boolean | string[]) => void;
  errors: Record<string, string>;
  keepSecretHint?: boolean;
}) {
  return (
    <>
      {fields.map((f) => {
        if (f.type === "multiselect") {
          const chosen = Array.isArray(values[f.name]) ? (values[f.name] as string[]) : [];
          return (
            <fieldset key={f.name} className="check-group">
              <legend>{f.label}</legend>
              {(f.options ?? []).map((o) => (
                <Checkbox
                  key={o}
                  label={SITE_LABEL[o] ?? o}
                  checked={chosen.includes(o)}
                  onChange={(e) => onChange(f.name, e.target.checked ? [...chosen, o] : chosen.filter((x) => x !== o))}
                />
              ))}
            </fieldset>
          );
        }
        if (f.type === "checkbox") {
          return (
            <Checkbox
              key={f.name}
              label={f.label}
              checked={Boolean(values[f.name])}
              onChange={(e) => onChange(f.name, e.target.checked)}
            />
          );
        }
        if (f.type === "select") {
          return (
            <SelectField
              key={f.name}
              label={f.label}
              value={String(values[f.name] ?? "")}
              options={(f.options ?? []).map((o) => ({ value: o, label: o }))}
              onChange={(e) => onChange(f.name, e.target.value)}
            />
          );
        }
        return (
          <Field
            key={f.name}
            label={f.label}
            type={f.secret ? "password" : f.type === "number" ? "number" : "text"}
            autoComplete={f.secret ? "off" : undefined}
            required={f.required && !keepSecretHint}
            value={String(values[f.name] ?? "")}
            hint={errors[f.name] ?? (keepSecretHint && f.secret ? "Leave blank to keep the saved key" : f.hint)}
            onChange={(e) => onChange(f.name, e.target.value)}
          />
        );
      })}
    </>
  );
}

function SourceForm({ adapter, source, onDone }: { adapter: Adapter; source?: Source; onDone: () => void }) {
  const m = useDiscoveryMutations();
  const [name, setName] = useState(source?.name ?? adapter.label);
  const [interval, setInterval] = useState(String(source?.interval_hours ?? Math.max(12, adapter.min_interval_hours)));
  const intervals = [1, 3, 6, 12, 24, 48, 168].filter((h) => h >= adapter.min_interval_hours);
  const [config, setConfig] = useState<Values>(() => fromConfig(adapter.config_fields, source?.config ?? {}));
  const [secret, setSecret] = useState<Values>({});
  const [error, setError] = useState<unknown>(null);
  const errs = fieldErrors(error);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const secretPayload = toPayload(adapter.secret_fields, secret);
    const company = typeof config.company === "string" ? config.company.trim() : "";
    const body: Record<string, unknown> = {
      name: !source && name.trim() === adapter.label && company ? company.slice(0, 100) : name.trim(),
      interval_hours: Number(interval) || 12,
      config: toPayload(adapter.config_fields, config),
    };
    if (!source || Object.keys(secretPayload).length) body.secret = adapter.secret_fields.length ? secretPayload : null;
    try {
      if (source) await m.updateSource.mutateAsync({ id: source.id, body });
      else await m.createSource.mutateAsync({ kind: adapter.kind, ...body } as never);
      onDone();
    } catch (err) {
      setError(err);
    }
  }

  return (
    <form className="entry-form" onSubmit={submit}>
      <p className="muted small">
        {adapter.description}{" "}
        <a href={adapter.terms_url} target="_blank" rel="noopener noreferrer">
          Terms and docs
        </a>
      </p>
      {adapter.how_to ? (
        <div className="how-to">
          <strong className="small">How to set it up</strong>
          <ol className="small">
            {adapter.how_to
              .split(/\s*\d\.\s+/)
              .filter(Boolean)
              .map((step) => (
                <li key={step}>{step}</li>
              ))}
          </ol>
        </div>
      ) : null}
      <div className="form-grid">
        <Field label="Name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        <SelectField
          label="Check every"
          value={interval}
          options={intervals.map((h) => ({ value: String(h), label: h < 24 ? `${h} hours` : h === 168 ? "week" : `${h / 24} days` }))}
          onChange={(e) => setInterval(e.target.value)}
        />
        <SpecFields
          fields={adapter.config_fields}
          values={config}
          errors={errs}
          onChange={(k, v) => setConfig((cur) => ({ ...cur, [k]: v }))}
        />
        <SpecFields
          fields={adapter.secret_fields}
          values={secret}
          errors={errs}
          keepSecretHint={Boolean(source?.has_secret)}
          onChange={(k, v) => setSecret((cur) => ({ ...cur, [k]: v }))}
        />
      </div>
      {adapter.secret_fields.length ? <p className="muted small">Keys are encrypted in the database and never shown again.</p> : null}
      {error ? <Notice>{errorMessage(error)}</Notice> : null}
      <div className="row">
        <Button type="submit" busy={m.createSource.isPending || m.updateSource.isPending}>
          {source ? "Save source" : "Add source"}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function statusText(s: Source): string {
  if (s.pending) return "Fetching...";
  if (!s.enabled) return "Off";
  if (s.last_status === "never") return "Not fetched yet";
  const when = s.last_run_at ? new Date(s.last_run_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
  if (s.last_status === "error") return `Failed ${when}`;
  return `${s.last_found} found, ${s.last_new} new · ${when}`;
}

function SourceTableRow({ source, adapter }: { source: Source; adapter?: Adapter }) {
  const m = useDiscoveryMutations();
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");

  if (mode === "edit" && adapter) {
    return (
      <tr>
        <td colSpan={5} style={{ padding: "18px 0" }}>
          <SourceForm adapter={adapter} source={source} onDone={() => setMode("view")} />
        </td>
      </tr>
    );
  }

  return (
    <>
      <tr>
        <td>
          <div className="row-title">{source.name}</div>
          {source.last_status === "error" && source.last_error ? (
            <div className="small text-danger">{source.last_error}</div>
          ) : source.last_status === "ok" && source.last_error ? (
            <div className="muted small">{source.last_error}</div>
          ) : null}
        </td>
        <td className="muted">{source.label}</td>
        <td>
          <span className={`badge${source.last_status === "error" ? " badge-warn" : ""}`} aria-live="polite">
            {statusText(source)}
          </span>
        </td>
        <td>
          <button
            type="button"
            role="switch"
            aria-checked={source.enabled}
            aria-label={`${source.enabled ? "Turn off" : "Turn on"} ${source.name}`}
            className={`toggle-sw${source.enabled ? " is-on" : ""}`}
            onClick={() => m.updateSource.mutate({ id: source.id, body: { enabled: !source.enabled } })}
          >
            <span className="toggle-thumb" />
          </button>
        </td>
        <td className="cell-action">
          <div className="row" style={{ justifyContent: "flex-end", gap: 4, flexWrap: "nowrap" }}>
            <Button
              variant="ghost"
              size="sm"
              disabled={!source.enabled || source.pending}
              busy={m.runSource.isPending && m.runSource.variables === source.id}
              onClick={() => m.runSource.mutate(source.id)}
            >
              Fetch now
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setMode("edit")}>
              Edit
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setMode("delete")}>
              Delete
            </Button>
          </div>
        </td>
      </tr>
      {mode === "delete" ? (
        <tr>
          <td colSpan={5}>
            <div className="confirm-row">
              <span className="small">Delete this source? Jobs it already found stay.</span>
              <Button variant="danger" size="sm" onClick={() => m.deleteSource.mutate(source.id)}>
                Delete
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setMode("view")}>
                Keep
              </Button>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

export function SourcesTab() {
  const sources = useSources();
  const adapters = useAdapters();
  const [adding, setAdding] = useState<string>("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [search, setSearch] = useState("");

  if (sources.isPending || adapters.isPending) return <FullPageLoader />;
  if (sources.isError) return <Notice>{errorMessage(sources.error)}</Notice>;
  if (adapters.isError) return <Notice>{errorMessage(adapters.error)}</Notice>;

  const byKind = new Map(adapters.data.map((a) => [a.kind, a]));
  const chosen = byKind.get(adding);

  // When no sources exist yet, show the grouped picker inline (matches first-run flow and tests).
  if (sources.data.length === 0) {
    return (
      <section className="stack" aria-label="Sources">
        {chosen ? (
          <div className="card">
            <h2>New source: {chosen.label}</h2>
            <SourceForm
              adapter={chosen}
              onDone={() => {
                setAdding("");
              }}
            />
          </div>
        ) : (
          <SourcePicker adapters={adapters.data} onPick={setAdding} />
        )}
        <p className="muted small">
          CareerLine only uses official APIs, public feeds and your own alert emails. It never scrapes sites that forbid it.
        </p>
      </section>
    );
  }

  const existingKinds = new Set(sources.data.map((s) => s.kind));
  const suggestions = adapters.data
    .filter((a) => !existingKinds.has(a.kind))
    .filter((a) => ["email_alerts", "usajobs", "greenhouse", "lever", "ashby"].includes(a.kind))
    .slice(0, 3);

  const needle = search.trim().toLowerCase();
  const filteredAdapters = needle
    ? adapters.data.filter((a) => `${a.label} ${a.description} ${a.group}`.toLowerCase().includes(needle))
    : adapters.data;

  return (
    <section className="stack" aria-label="Sources">
      <div className="row-between">
        <div />
        <Button
          variant="primary"
          onClick={() => {
            setAdding("");
            setDrawerOpen(true);
          }}
        >
          <PlusIcon />
          Add a source
        </Button>
      </div>

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Source</th>
              <th scope="col">Type</th>
              <th scope="col">Status</th>
              <th scope="col">On</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {sources.data.map((s) => (
              <SourceTableRow key={s.id} source={s} adapter={byKind.get(s.kind)} />
            ))}
          </tbody>
        </table>
      </div>

      {suggestions.length > 0 ? (
        <section style={{ marginTop: 12 }}>
          <h2 style={{ marginBottom: 8 }}>Good ones to add next</h2>
          <ul className="rows-list">
            {suggestions.map((a) => (
              <li key={a.kind} className="row-between" style={{ gap: 16 }}>
                <div>
                  <div className="row-title">{a.label}</div>
                  <div className="muted small">{a.description}</div>
                </div>
                <div className="row">
                  <span className="muted small">
                    {a.secret_fields.length
                      ? a.group === "inbox"
                        ? "Needs an app password"
                        : "Needs a free key"
                      : "No key needed"}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setAdding(a.kind);
                      setDrawerOpen(true);
                    }}
                  >
                    Set up
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <p className="muted small">
        CareerLine only uses official APIs, public feeds and your own alert emails. It never scrapes sites that forbid it.
      </p>

      <SlideDrawer
        open={drawerOpen}
        title={chosen ? `Set up ${chosen.label}` : "Where should CareerLine look?"}
        onClose={() => {
          setDrawerOpen(false);
          setAdding("");
        }}
      >
        {chosen ? (
          <SourceForm
            adapter={chosen}
            onDone={() => {
              setAdding("");
              setDrawerOpen(false);
            }}
          />
        ) : (
          <div className="stack">
            {byKind.has("email_alerts") ? (
              <div className="next-box row-between" style={{ padding: 16, gap: 12 }}>
                <div>
                  <div className="row-title">Start with job alert emails</div>
                  <p className="small">
                    Covers LinkedIn, Indeed, GovernmentJobs, Workday, USAJOBS and more. Your mailbox is only read, never changed.
                  </p>
                </div>
                <Button variant="primary" size="sm" onClick={() => setAdding("email_alerts")}>
                  Set up
                </Button>
              </div>
            ) : null}

            <input
              type="search"
              placeholder="Find a source or a company"
              aria-label="Find a source or a company"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />

            {ADAPTER_GROUPS.filter((g) => g.group !== "inbox" || needle).map((g) => {
              const items = filteredAdapters.filter((a) => a.group === g.group);
              if (!items.length) return null;
              return (
                <div key={g.group} className="stack-sm">
                  <h3 className="muted small" style={{ textTransform: "none", letterSpacing: 0 }}>
                    {g.title}
                  </h3>
                  <ul className="rows-list">
                    {items.map((a) => (
                      <li key={a.kind}>
                        <button
                          type="button"
                          className="source-drawer-row"
                          onClick={() => setAdding(a.kind)}
                        >
                          <div>
                            <div className="row-title">{a.label}</div>
                            <div className="muted small">{a.description}</div>
                          </div>
                          <span className="muted small">
                            {a.secret_fields.length
                              ? a.group === "inbox"
                                ? "App password"
                                : "Free key"
                              : "No key"}{" "}
                            &rsaquo;
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        )}
      </SlideDrawer>
    </section>
  );
}

function SourcePicker({
  adapters,
  onPick,
  onCancel,
}: {
  adapters: Adapter[];
  onPick: (kind: string) => void;
  onCancel?: () => void;
}) {
  return (
    <div className="stack">
      <div className="row-between">
        <h2>Where should CareerLine look for jobs?</h2>
        {onCancel ? (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
      {ADAPTER_GROUPS.map((g) => {
        const items = adapters.filter((a) => a.group === g.group);
        if (!items.length) return null;
        return (
          <section key={g.group} aria-label={g.title} className="stack-sm">
            <div>
              <h3>{g.title}</h3>
              <p className="muted small">{g.blurb}</p>
            </div>
            <ul className="source-grid">
              {items.map((a) => (
                <li key={a.kind}>
                  <button type="button" className="source-card" onClick={() => onPick(a.kind)}>
                    <span className="source-card-title">{a.label}</span>
                    <span className="muted small">{a.description}</span>
                    <span className="badge">
                      {a.secret_fields.length
                        ? a.group === "inbox"
                          ? "Needs an app password"
                          : "Needs a free key"
                        : "No key needed"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
