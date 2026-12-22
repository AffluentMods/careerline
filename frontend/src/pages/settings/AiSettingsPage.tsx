// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { DraftNotice, SaveBar } from "../../components/FormExtras";
import { LoadError, StaleNotice } from "../../components/Load";
import { Button, Field, FullPageLoader, Notice, RadioRows, SettingRow, Switch } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import {
  FEATURE_LABEL,
  formatMicros,
  useAiMutations,
  useAiSettings,
  useAiUsage,
  type AiProvider,
  type AiSettings,
} from "../../lib/ai";
import { useDraft } from "../../lib/drafts";
import { centsToInput, formatAgo, parseMoney } from "../../lib/tracker";
import { useUnsaved } from "../../lib/unsaved";
import { PROVIDER_NAME, SettingsLayout } from "./SettingsLayout";

const PROVIDERS: { value: AiProvider; label: string; hint: string }[] = [
  { value: "none", label: PROVIDER_NAME.none, hint: "Keyword scoring and templates. Nothing is sent anywhere." },
  { value: "anthropic", label: PROVIDER_NAME.anthropic, hint: "Uses your own API key" },
  { value: "openai", label: PROVIDER_NAME.openai, hint: "Uses your own API key" },
  { value: "ollama", label: PROVIDER_NAME.ollama, hint: "Local models that you run yourself" },
];

export function AiSettingsPage() {
  const settings = useAiSettings();
  return (
    <SettingsLayout
      at="ai"
      sub="Optional. AI only uses your verified vault facts, and job postings are treated as untrusted text."
    >
      {settings.isPending ? <FullPageLoader /> : null}
      {settings.isError && !settings.data ? <LoadError error={settings.error} onRetry={settings.refetch} /> : null}
      <StaleNotice query={settings} />
      {settings.data ? <AiForm initial={settings.data} /> : null}
      <Usage />
    </SettingsLayout>
  );
}

/** Dollars per million tokens. NaN when it isn't a number, null when it's empty. */
export function parsePrice(input: string): number | null {
  const text = input.trim().replace(/^\$/, "");
  if (!text) return null;
  return /^\d+(\.\d+)?$|^\.\d+$/.test(text) ? Number(text) : NaN;
}

/** A saved key only belongs to the service it was typed in for. */
export function keyStillFits(
  saved: Pick<AiSettings, "provider" | "base_url" | "has_api_key" | "has_key">,
  provider: AiProvider,
  baseUrl: string,
): boolean {
  if (!(saved.has_key ?? saved.has_api_key) || saved.provider !== provider) return false;
  const plain = (url: string) => url.trim().replace(/\/+$/, "");
  return provider === "anthropic" || plain(saved.base_url) === plain(baseUrl);
}

function toForm(s: AiSettings) {
  return {
    provider: s.provider,
    baseUrl: s.base_url,
    scoring: s.model_scoring,
    writing: s.model_writing,
    chat: s.model_chat,
    redact: s.redact_pii,
    autoScore: s.auto_score,
    budget: centsToInput(s.monthly_budget_cents),
    priceIn: s.price_input_per_mtok == null ? "" : String(s.price_input_per_mtok),
    priceOut: s.price_output_per_mtok == null ? "" : String(s.price_output_per_mtok),
  };
}

function AiForm({ initial }: { initial: AiSettings }) {
  const m = useAiMutations();
  const draft = useDraft("settings-ai", toForm(initial));
  const f = draft.value;
  const { provider, baseUrl } = f;
  // Typed keys are never kept as a draft.
  const [apiKey, setApiKey] = useState("");
  const { release } = useUnsaved(Boolean(apiKey), () => setApiKey(""));
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const defaults = initial.defaults[provider] ?? { scoring: "", writing: "", chat: "" };
  const needsKey = provider === "anthropic" || provider === "openai";
  const needsUrl = provider === "openai" || provider === "ollama";
  const dirty = draft.dirty || Boolean(apiKey);
  const savedKey = keyStillFits(initial, provider, baseUrl);
  const dropsKey = Boolean(initial.has_key ?? initial.has_api_key) && !savedKey && !apiKey;
  const canPrice = initial.price_known !== undefined && provider !== "none";
  const priceMissing = initial.price_known === false && initial.provider === provider;

  function set(patch: Partial<typeof f>) {
    setSaved(false);
    draft.set((cur) => ({ ...cur, ...patch }));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const budgetCents = parseMoney(f.budget);
    if (Number.isNaN(budgetCents)) return setError("The budget must be a dollar amount, like 5 or 12.50.");
    const priceIn = parsePrice(f.priceIn);
    const priceOut = parsePrice(f.priceOut);
    if (Number.isNaN(priceIn) || Number.isNaN(priceOut)) return setError("Prices must be dollar amounts, like 3 or 0.15.");
    if (canPrice && (priceIn === null) !== (priceOut === null)) return setError("Enter both prices, or neither.");
    setError(null);
    setSaved(false);
    try {
      const out = await m.save.mutateAsync({
        provider,
        base_url: needsUrl ? baseUrl.trim() : "",
        api_key: apiKey ? apiKey : provider === "none" ? null : undefined,
        model_scoring: f.scoring.trim(),
        model_writing: f.writing.trim(),
        model_chat: f.chat.trim(),
        redact_pii: f.redact,
        auto_score: f.autoScore,
        monthly_budget_cents: budgetCents,
        ...(canPrice ? { price_input_per_mtok: priceIn, price_output_per_mtok: priceOut } : {}),
      });
      release();
      setApiKey("");
      draft.done(toForm(out));
      draft.set(toForm(out));
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const modelFields = (
    <>
      <Field
        label="Scoring"
        value={f.scoring}
        placeholder={defaults.scoring}
        hint="A fast, inexpensive model"
        required={provider !== "anthropic"}
        onChange={(e) => set({ scoring: e.target.value })}
      />
      <Field
        label="Writing"
        value={f.writing}
        placeholder={defaults.writing}
        hint="Resumes and cover letters"
        required={provider !== "anthropic"}
        onChange={(e) => set({ writing: e.target.value })}
      />
      <Field
        label="Chat"
        value={f.chat}
        placeholder={defaults.chat}
        hint="Assistant and practice interviews"
        required={provider !== "anthropic"}
        onChange={(e) => set({ chat: e.target.value })}
      />
    </>
  );

  return (
    <form className="stack" onSubmit={submit}>
      <DraftNotice draft={draft} />
      <RadioRows
        legend="Which model should CareerLine use?"
        name="provider"
        value={provider}
        options={PROVIDERS}
        onChange={(next) => {
          set({
            provider: next,
            baseUrl: next === initial.provider ? initial.base_url : (initial.default_base_urls[next] ?? ""),
          });
        }}
      />

      {provider !== "none" ? (
        <div className="ai-rows">
          {needsUrl || needsKey ? (
            <SettingRow title="Connection" hint={needsKey ? "The key is your own. Calls are billed to it." : undefined}>
              {needsUrl ? (
                <Field
                  label="API base URL"
                  type="url"
                  required
                  value={baseUrl}
                  placeholder={initial.default_base_urls[provider]}
                  hint={
                    initial.private_endpoints_allowed
                      ? "Local and private-network addresses are allowed for you."
                      : "Only public internet addresses are allowed on this server."
                  }
                  onChange={(e) => set({ baseUrl: e.target.value })}
                />
              ) : null}
              {needsKey ? (
                <Field
                  label="API key"
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  required={provider === "anthropic" && !savedKey}
                  placeholder={savedKey ? "Saved. Type to replace it." : undefined}
                  hint={
                    dropsKey
                      ? "The saved key was for the other service. It's removed when you save, so enter the key for this one."
                      : "Stored encrypted and never shown again."
                  }
                  onChange={(e) => {
                    setSaved(false);
                    setApiKey(e.target.value);
                  }}
                />
              ) : null}
            </SettingRow>
          ) : null}
          <SettingRow title="Cost" hint="AI calls stop when estimated spend reaches this.">
            <Field
              label="Monthly limit in dollars (optional)"
              inputMode="decimal"
              value={f.budget}
              placeholder="No limit"
              onChange={(e) => set({ budget: e.target.value })}
            />
            {canPrice ? (
              <>
                {priceMissing ? (
                  <Notice tone="info">
                    CareerLine doesn&apos;t know what your model costs, so it can&apos;t keep a monthly limit. Enter the
                    prices from your provider&apos;s price list.
                  </Notice>
                ) : null}
                <details open={priceMissing || Boolean(f.priceIn || f.priceOut) || undefined}>
                  <summary>Set the price yourself</summary>
                  <div className="form-grid details-body">
                    <Field
                      label="Tokens in (optional)"
                      inputMode="decimal"
                      value={f.priceIn}
                      hint="Dollars per million tokens"
                      onChange={(e) => set({ priceIn: e.target.value })}
                    />
                    <Field
                      label="Tokens out (optional)"
                      inputMode="decimal"
                      value={f.priceOut}
                      hint="Dollars per million tokens"
                      onChange={(e) => set({ priceOut: e.target.value })}
                    />
                  </div>
                </details>
              </>
            ) : null}
          </SettingRow>
          <SettingRow title="Privacy and scoring">
            <Switch
              label="Remove contact details first"
              hint="Emails, phone numbers and street addresses are stripped before sending to a hosted model"
              checked={f.redact}
              onChange={(redact) => set({ redact })}
            />
            <Switch
              label="Score new matches with AI"
              hint="Other jobs get a free keyword score. You can always score one by hand."
              checked={f.autoScore}
              onChange={(autoScore) => set({ autoScore })}
            />
          </SettingRow>
          {provider === "anthropic" ? (
            <SettingRow title="Advanced" hint="The defaults suit most people.">
              <details>
                <summary>Choose models for scoring, writing and chat</summary>
                <div className="stack details-body">{modelFields}</div>
              </details>
            </SettingRow>
          ) : (
            <SettingRow title="Models" hint="The exact names your service uses.">
              {modelFields}
            </SettingRow>
          )}
        </div>
      ) : null}

      {error ? <Notice>{error}</Notice> : null}
      {m.test.data && !dirty ? (
        <Notice tone="success">
          Connected to {m.test.data.model} in {(m.test.data.duration_ms / 1000).toFixed(1)} seconds.
        </Notice>
      ) : null}
      {m.test.error && !dirty ? <Notice>{errorMessage(m.test.error)}</Notice> : null}
      {provider !== "none" ? (
        <div className="row">
          <Button
            type="button"
            variant="secondary"
            busy={m.test.isPending}
            disabled={dirty || initial.provider === "none"}
            onClick={() => m.test.mutate()}
          >
            Test connection
          </Button>
          {dirty || initial.provider === "none" ? <span className="muted small">Save first, then test.</span> : null}
        </div>
      ) : null}
      <SaveBar
        dirty={dirty}
        busy={m.save.isPending}
        label="Save AI settings"
        saved={saved ? "AI settings saved." : null}
        onDiscard={() => {
          draft.reset();
          setApiKey("");
          setError(null);
        }}
      />
    </form>
  );
}

function Usage() {
  const usage = useAiUsage();
  if (!usage.data || usage.data.month_calls === 0) return null;
  const u = usage.data;
  const problems = u.recent.filter((r) => r.status !== "ok").slice(0, 8);
  return (
    <section className="sec">
      <h2>Used this month</h2>
      <p className="muted">
        {u.month_calls} call{u.month_calls === 1 ? "" : "s"}, about {formatMicros(u.month_cost_micros)}
        {u.unknown_cost_calls ? `, plus ${u.unknown_cost_calls} with no known price` : ""}. Estimated from published
        prices. Your provider&apos;s bill is what counts.
      </p>
      <div className="table-wrap details-body">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Used for</th>
              <th scope="col" className="num-col">
                Calls
              </th>
              <th scope="col" className="num-col">
                Tokens in
              </th>
              <th scope="col" className="num-col">
                Tokens out
              </th>
              <th scope="col" className="num-col">
                About
              </th>
            </tr>
          </thead>
          <tbody>
            {u.by_feature.map((f) => (
              <tr key={f.feature}>
                <td>{FEATURE_LABEL[f.feature] ?? f.feature}</td>
                <td className="num-col">{f.calls}</td>
                <td className="num-col">{f.input_tokens.toLocaleString()}</td>
                <td className="num-col">{f.output_tokens.toLocaleString()}</td>
                <td className="num-col">{formatMicros(f.cost_micros)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {problems.length ? (
        <details className="details-body">
          <summary>Recent problems</summary>
          <ul className="rows tight">
            {problems.map((r, i) => (
              <li key={i}>
                <div>
                  <div>
                    {FEATURE_LABEL[r.feature] ?? r.feature}, {r.status.replaceAll("_", " ")}
                  </div>
                  <div className="muted small">
                    {formatAgo(r.created_at)}
                    {r.error ? `: ${r.error}` : ""}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
