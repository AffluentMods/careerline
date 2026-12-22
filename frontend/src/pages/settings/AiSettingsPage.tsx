// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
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
import { centsToInput, formatAgo, parseMoney } from "../../lib/tracker";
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
      {settings.isError ? <Notice>{errorMessage(settings.error)}</Notice> : null}
      {settings.data ? <AiForm initial={settings.data} /> : null}
      <Usage />
    </SettingsLayout>
  );
}

function AiForm({ initial }: { initial: AiSettings }) {
  const m = useAiMutations();
  const [provider, setProvider] = useState<AiProvider>(initial.provider);
  const [baseUrl, setBaseUrl] = useState(initial.base_url);
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState({
    scoring: initial.model_scoring,
    writing: initial.model_writing,
    chat: initial.model_chat,
  });
  const [redact, setRedact] = useState(initial.redact_pii);
  const [autoScore, setAutoScore] = useState(initial.auto_score);
  const [budget, setBudget] = useState(centsToInput(initial.monthly_budget_cents));
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const defaults = initial.defaults[provider] ?? { scoring: "", writing: "", chat: "" };
  const needsKey = provider === "anthropic" || provider === "openai";
  const needsUrl = provider === "openai" || provider === "ollama";

  async function submit(e: FormEvent) {
    e.preventDefault();
    const budgetCents = parseMoney(budget);
    if (Number.isNaN(budgetCents)) return setError("The budget must be a dollar amount, like 5 or 12.50.");
    setError(null);
    setSaved(false);
    try {
      await m.save.mutateAsync({
        provider,
        base_url: needsUrl ? baseUrl.trim() : "",
        api_key: apiKey ? apiKey : provider === "none" ? null : undefined,
        model_scoring: models.scoring.trim(),
        model_writing: models.writing.trim(),
        model_chat: models.chat.trim(),
        redact_pii: redact,
        auto_score: autoScore,
        monthly_budget_cents: budgetCents,
      });
      setApiKey("");
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const modelFields = (
    <>
      <Field
        label="Scoring"
        value={models.scoring}
        placeholder={defaults.scoring}
        hint="A fast, inexpensive model"
        required={provider !== "anthropic"}
        onChange={(e) => setModels({ ...models, scoring: e.target.value })}
      />
      <Field
        label="Writing"
        value={models.writing}
        placeholder={defaults.writing}
        hint="Resumes and cover letters"
        required={provider !== "anthropic"}
        onChange={(e) => setModels({ ...models, writing: e.target.value })}
      />
      <Field
        label="Chat"
        value={models.chat}
        placeholder={defaults.chat}
        hint="Assistant and practice interviews"
        required={provider !== "anthropic"}
        onChange={(e) => setModels({ ...models, chat: e.target.value })}
      />
    </>
  );
  const savedKey = initial.has_api_key && initial.provider === provider;

  return (
    <form className="stack" onSubmit={submit}>
      <RadioRows
        legend="Which model should CareerLine use?"
        name="provider"
        value={provider}
        options={PROVIDERS}
        onChange={(next) => {
          setProvider(next);
          setSaved(false);
          setBaseUrl(next === initial.provider ? initial.base_url : (initial.default_base_urls[next] ?? ""));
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
                  onChange={(e) => setBaseUrl(e.target.value)}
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
                  hint="Stored encrypted and never shown again."
                  onChange={(e) => setApiKey(e.target.value)}
                />
              ) : null}
            </SettingRow>
          ) : null}
          <SettingRow title="Cost" hint="AI calls stop when estimated spend reaches this.">
            <Field
              label="Monthly limit in dollars (optional)"
              inputMode="decimal"
              value={budget}
              placeholder="No limit"
              onChange={(e) => setBudget(e.target.value)}
            />
          </SettingRow>
          <SettingRow title="Privacy and scoring">
            <Switch
              label="Remove contact details first"
              hint="Emails, phone numbers and street addresses are stripped before sending to a hosted model"
              checked={redact}
              onChange={setRedact}
            />
            <Switch
              label="Score new matches with AI"
              hint="Other jobs get a free keyword score. You can always score one by hand."
              checked={autoScore}
              onChange={setAutoScore}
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
      {saved ? <Notice tone="success">AI settings saved.</Notice> : null}
      {m.test.data ? (
        <Notice tone="success">
          Connected to {m.test.data.model} in {(m.test.data.duration_ms / 1000).toFixed(1)} seconds.
        </Notice>
      ) : null}
      {m.test.error ? <Notice>{errorMessage(m.test.error)}</Notice> : null}
      <div className="settings-save">
        <Button type="submit" busy={m.save.isPending}>
          Save AI settings
        </Button>
        {initial.provider !== "none" ? (
          <Button type="button" variant="secondary" busy={m.test.isPending} onClick={() => m.test.mutate()}>
            Test connection
          </Button>
        ) : null}
      </div>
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
