// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent, type ReactNode } from "react";
import { DraftNotice } from "../../components/FormExtras";
import { ChevronRightIcon } from "../../components/icons";
import { LoadError, StaleNotice } from "../../components/Load";
import { Menu } from "../../components/Menu";
import { AddButton } from "../../components/PageHead";
import {
  Button,
  Checkbox,
  ConfirmRow,
  Field,
  FullPageLoader,
  Notice,
  SearchField,
  SelectField,
  SlideDrawer,
} from "../../components/ui";
import { errorMessage, fieldErrors } from "../../lib/api";
import { useAuthStatus } from "../../lib/auth";
import {
  ADAPTER_GROUPS,
  useAdapters,
  useDiscoveryMutations,
  useSources,
  type Adapter,
  type AdapterGroup,
  type FieldSpec,
  type Source,
} from "../../lib/discovery";
import { useDraft } from "../../lib/drafts";
import { formatAgo } from "../../lib/tracker";
import { useLeave, useUnsaved } from "../../lib/unsaved";
import { SetupHead } from "./SetupHead";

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
            <fieldset key={f.name} className="span-2 check-grid">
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
            error={errors[f.name]}
            hint={keepSecretHint && f.secret ? "Leave blank to keep the saved key" : f.hint}
            onChange={(e) => onChange(f.name, e.target.value)}
          />
        );
      })}
    </>
  );
}

function SourceForm({ adapter, source, onDone }: { adapter: Adapter; source?: Source; onDone: () => void }) {
  const m = useDiscoveryMutations();
  const leave = useLeave();
  const draft = useDraft(`source-${source?.id ?? adapter.kind}`, {
    name: source?.name ?? adapter.label,
    interval: String(source?.interval_hours ?? Math.max(12, adapter.min_interval_hours)),
    config: fromConfig(adapter.config_fields, source?.config ?? {}),
  });
  const { name, interval, config } = draft.value;
  const set = (change: Partial<typeof draft.value>) => draft.set((now) => ({ ...now, ...change }));
  const intervals = [1, 3, 6, 12, 24, 48, 168].filter((h) => h >= adapter.min_interval_hours);
  // Keys and passwords are never kept as a draft.
  const [secret, setSecret] = useState<Values>({});
  const typedSecret = useUnsaved(Object.values(secret).some(Boolean));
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
      draft.done();
      typedSecret.release();
      onDone();
    } catch (err) {
      setError(err);
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      <DraftNotice draft={draft} />
      <p>
        {adapter.description}{" "}
        <a href={adapter.terms_url} target="_blank" rel="noopener noreferrer">
          Terms and docs
        </a>
      </p>
      {adapter.how_to ? (
        <div className="panel">
          <h3>How to set it up</h3>
          <ol className="steps">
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
        <Field label="Name" required maxLength={100} value={name} onChange={(e) => set({ name: e.target.value })} />
        <SelectField
          label="Check every"
          value={interval}
          options={intervals.map((h) => ({ value: String(h), label: intervalLabel(h) }))}
          onChange={(e) => set({ interval: e.target.value })}
        />
        <SpecFields
          fields={adapter.config_fields}
          values={config}
          errors={errs}
          onChange={(k, v) => set({ config: { ...config, [k]: v } })}
        />
        <SpecFields
          fields={adapter.secret_fields}
          values={secret}
          errors={errs}
          keepSecretHint={Boolean(source?.has_secret)}
          onChange={(k, v) => setSecret((cur) => ({ ...cur, [k]: v }))}
        />
      </div>
      {adapter.secret_fields.length ? (
        <p className="muted small">Keys are encrypted in the database and never shown again.</p>
      ) : null}
      {error ? <Notice>{errorMessage(error)}</Notice> : null}
      <div className="row">
        <Button type="submit" busy={m.createSource.isPending || m.updateSource.isPending}>
          {source ? "Save source" : "Add source"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => leave(onDone)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function intervalLabel(hours: number): string {
  if (hours === 1) return "hour";
  if (hours === 24) return "day";
  if (hours === 168) return "week";
  return hours < 24 ? `${hours} hours` : `${hours / 24} days`;
}

function needs(a: Adapter): string {
  if (!a.secret_fields.length) return "No key";
  return a.group === "inbox" ? "App password" : "Free key";
}

const HONEST =
  "CareerLine only uses official APIs, public feeds and your own alert emails. It never scrapes sites that forbid it.";

export function sourcesSentence(sources: Source[]): string {
  const on = sources.filter((s) => s.enabled);
  const failing = on.filter((s) => s.last_status === "error").length;
  if (!sources.length) return "Pick where CareerLine looks for jobs. You can add more later.";
  if (!on.length) return "No source is on, so no new jobs are coming in.";
  if (failing) return `${failing} source${failing === 1 ? " isn't" : "s aren't"} working.`;
  return `${on.length} source${on.length === 1 ? " is" : "s are"} on. New jobs come in by themselves.`;
}

function SourceStatus({ source: s, demo }: { source: Source; demo: boolean }) {
  if (s.pending) return <span className="badge badge-info">Fetching...</span>;
  if (!s.enabled) return <span className="badge">{demo ? "Off in demo mode" : "Off"}</span>;
  if (s.last_status === "never" || !s.last_run_at) return <span className="badge">Not fetched yet</span>;
  const when = formatAgo(s.last_run_at);
  if (s.last_status === "error") return <span className="badge badge-warn">Failed {when}</span>;
  return (
    <>
      <span className="badge badge-ok">Working</span>{" "}
      <span className="muted small">
        {s.last_new} new of {s.last_found}, {when}
      </span>
    </>
  );
}

function SourceRow({ source, demo, onEdit }: { source: Source; demo: boolean; onEdit?: () => void }) {
  const m = useDiscoveryMutations();
  const [deleting, setDeleting] = useState(false);
  const error = m.runSource.error ?? m.updateSource.error ?? m.deleteSource.error;
  return (
    <>
      <tr>
        <td>
          <div className="row-title">{source.name}</div>
          {source.last_error && source.last_status !== "never" ? (
            <div className={`small ${source.last_status === "error" ? "text-danger" : "muted"}`}>{source.last_error}</div>
          ) : null}
        </td>
        <td>{source.label}</td>
        <td aria-live="polite">
          <SourceStatus source={source} demo={demo} />
        </td>
        <td>
          <button
            type="button"
            role="switch"
            aria-checked={source.enabled}
            aria-label={source.name}
            className="switch"
            onClick={() => m.updateSource.mutate({ id: source.id, body: { enabled: !source.enabled } })}
          />
        </td>
        <td className="cell-action">
          <Menu
            label={`Fetch, edit or delete ${source.name}`}
            items={[
              ...(source.enabled && !source.pending
                ? [{ label: "Fetch now", onSelect: () => m.runSource.mutate(source.id) }]
                : []),
              ...(onEdit ? [{ label: "Edit", onSelect: onEdit }] : []),
              { label: "Delete", danger: true, onSelect: () => setDeleting(true) },
            ]}
          />
        </td>
      </tr>
      {deleting || error ? (
        <tr>
          <td colSpan={5}>
            {error ? <Notice>{errorMessage(error)}</Notice> : null}
            {deleting ? (
              <ConfirmRow
                action="Delete source"
                busy={m.deleteSource.isPending}
                onConfirm={() => m.deleteSource.mutate(source.id)}
                onCancel={() => setDeleting(false)}
              >
                Delete {source.name}? Jobs it already found stay.
              </ConfirmRow>
            ) : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}

function PickRow({ title, text, end, onPick }: { title: string; text: string; end: ReactNode; onPick: () => void }) {
  return (
    <li>
      <button type="button" className="pick-row" onClick={onPick}>
        <span className="grow">
          <span className="row-title">{title}</span>
          <span className="muted small">{text}</span>
        </span>
        <span className="muted small nowrap">{end}</span>
        <ChevronRightIcon />
      </button>
    </li>
  );
}

/** Every kind of source, grouped, each group named by its heading. */
function GroupedPicker({ adapters, onPick }: { adapters: Adapter[]; onPick: (kind: string) => void }) {
  return (
    <>
      {ADAPTER_GROUPS.map((g) => {
        const items = adapters.filter((a) => a.group === g.group);
        if (!items.length) return null;
        return (
          <section key={g.group} aria-label={g.title}>
            <h2>{g.title}</h2>
            <p className="muted small">{g.blurb}</p>
            <ul className="rows tight">
              {items.map((a) => (
                <PickRow key={a.kind} title={a.label} text={a.description} end={needs(a)} onPick={() => onPick(a.kind)} />
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

const MORE_PLACES: { group: AdapterGroup; title: string; text: string }[] = [
  { group: "remote", title: "Remote job boards", text: "Remote-only boards, filtered by your keywords" },
  { group: "company", title: "Specific companies", text: "Every opening at a company you want" },
  { group: "community", title: "Community", text: "Posted directly by founders and hiring managers" },
];

/** The picker in the drawer: alert emails first, then search engines, then the groups that open up. */
function DrawerPicker({
  adapters,
  group,
  onGroup,
  onPick,
}: {
  adapters: Adapter[];
  group: AdapterGroup | null;
  onGroup: (g: AdapterGroup | null) => void;
  onPick: (kind: string) => void;
}) {
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const row = (a: Adapter) => (
    <PickRow key={a.kind} title={a.label} text={a.description} end={needs(a)} onPick={() => onPick(a.kind)} />
  );
  const found = adapters.filter((a) => `${a.label} ${a.description}`.toLowerCase().includes(needle));
  const inGroup = (g: AdapterGroup) => adapters.filter((a) => a.group === g);
  const open = MORE_PLACES.find((g) => g.group === group);

  if (open) {
    return (
      <section aria-label={open.title}>
        <button type="button" className="link-btn" onClick={() => onGroup(null)}>
          Back to all sources
        </button>
        <h3>{open.title}</h3>
        <p className="muted">{open.text}.</p>
        <ul className="rows tight">{inGroup(open.group).map(row)}</ul>
      </section>
    );
  }
  return (
    <>
      {adapters.some((a) => a.kind === "email_alerts") && !needle ? (
        <div className="next row-between">
          <div>
            <h3>Start with job alert emails</h3>
            <p className="small">
              Covers LinkedIn, Indeed, GovernmentJobs, Workday, USAJOBS and more. Your mailbox is only read, never changed.
            </p>
          </div>
          <Button size="sm" onClick={() => onPick("email_alerts")}>
            Set up
          </Button>
        </div>
      ) : null}
      <SearchField label="Find a source or a company" value={search} onChange={setSearch} />
      {needle ? (
        found.length ? (
          <ul className="rows tight">{found.map(row)}</ul>
        ) : (
          <p className="muted">
            Nothing is called &ldquo;{search.trim()}&rdquo;. For one employer, open Specific companies and pick the job board
            its careers page uses.
          </p>
        )
      ) : (
        <>
          {inGroup("search").length ? (
            <section>
              <h3 className="muted">Job search engines</h3>
              <ul className="rows tight">{inGroup("search").map(row)}</ul>
            </section>
          ) : null}
          <section>
            <h3 className="muted">More places</h3>
            <ul className="rows tight">
              {MORE_PLACES.filter((g) => inGroup(g.group).length).map((g) => (
                <PickRow key={g.group} title={g.title} text={g.text} end="No key" onPick={() => onGroup(g.group)} />
              ))}
            </ul>
          </section>
        </>
      )}
    </>
  );
}

const SUGGESTED: { title: string; text: string; needs: string; kind?: string; group?: AdapterGroup }[] = [
  {
    title: "Job alert emails",
    text: "LinkedIn, Indeed, GovernmentJobs, Workday and more, read from the alerts they already send you",
    needs: "Needs an app password",
    kind: "email_alerts",
  },
  { title: "USAJOBS", text: "U.S. federal jobs from the official API", needs: "Needs a free key", kind: "usajobs" },
  {
    title: "Specific companies",
    text: "Every opening at a company you want to work for",
    needs: "No key needed",
    group: "company",
  },
];

type Panel = { mode: "pick"; group: AdapterGroup | null } | { mode: "new"; kind: string } | { mode: "edit"; id: string };

export function SourcesTab() {
  const sources = useSources();
  const adapters = useAdapters();
  const demo = Boolean(useAuthStatus().data?.demo);
  const [panel, setPanel] = useState<Panel | null>(null);

  if (!sources.data || !adapters.data) {
    // Only an error page when there's nothing to show. A failed refresh keeps an open form.
    const failed = [sources, adapters].find((x) => x.isError && !x.data);
    if (!failed) return <FullPageLoader />;
    return (
      <div className="page">
        <SetupHead />
        <LoadError error={failed.error} onRetry={failed.refetch} />
      </div>
    );
  }

  const byKind = new Map(adapters.data.map((a) => [a.kind, a]));
  const first = sources.data.length === 0;
  const editing = panel?.mode === "edit" ? sources.data.find((s) => s.id === panel.id) : undefined;
  const chosen = panel?.mode === "new" ? byKind.get(panel.kind) : editing ? byKind.get(editing.kind) : undefined;
  const used = new Set(sources.data.map((s) => s.kind));
  const suggestions = SUGGESTED.filter((s) => (s.kind ? byKind.has(s.kind) && !used.has(s.kind) : true));
  const close = () => setPanel(null);

  return (
    <div className="page">
      <SetupHead
        sub={sourcesSentence(sources.data)}
        actions={
          first ? undefined : <AddButton label="Add a source" onClick={() => setPanel({ mode: "pick", group: null })} />
        }
      />
      <StaleNotice query={[sources, adapters]} />
      {first ? (
        <div className="stack-lg pick-first">
          <GroupedPicker adapters={adapters.data} onPick={(kind) => setPanel({ mode: "new", kind })} />
        </div>
      ) : (
        <>
          <table className="data-table stacks">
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
                <SourceRow
                  key={s.id}
                  source={s}
                  demo={demo}
                  onEdit={byKind.has(s.kind) ? () => setPanel({ mode: "edit", id: s.id }) : undefined}
                />
              ))}
            </tbody>
          </table>
          <section className="sources-next">
            <h2>Good ones to add next</h2>
            <ul className="rows">
              {suggestions.map((s) => (
                <li key={s.title}>
                  <div className="grow">
                    <div className="row-title">{s.title}</div>
                    <div className="muted small">{s.text}</div>
                  </div>
                  <span className="muted wide-only">{s.needs}</span>
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-label={`Set up ${s.title}`}
                    onClick={() =>
                      setPanel(s.kind ? { mode: "new", kind: s.kind } : { mode: "pick", group: s.group ?? null })
                    }
                  >
                    Set up
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
      <p className="muted small sources-note">{HONEST}</p>

      <SlideDrawer
        open={Boolean(panel)}
        wide
        title={editing ? `Edit ${editing.name}` : chosen ? `Set up ${chosen.label}` : "Where should CareerLine look?"}
        onClose={close}
      >
        {chosen ? (
          <SourceForm key={editing?.id ?? chosen.kind} adapter={chosen} source={editing} onDone={close} />
        ) : panel?.mode === "pick" ? (
          <DrawerPicker
            adapters={adapters.data}
            group={panel.group}
            onGroup={(group) => setPanel({ mode: "pick", group })}
            onPick={(kind) => setPanel({ mode: "new", kind })}
          />
        ) : null}
      </SlideDrawer>
    </div>
  );
}
