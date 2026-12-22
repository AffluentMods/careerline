// SPDX-License-Identifier: Apache-2.0
import { useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { CopyButton } from "../components/CopyButton";
import { LoadError, Placeholder, StaleNotice } from "../components/Load";
import { Button, Field, FullPageLoader, Notice, SettingRow } from "../components/ui";
import { api, errorMessage, fieldErrors, saveBlob, type MfaSetup, type SessionInfo } from "../lib/api";
import { ssoErrorMessage, useAuthStatus, useForgetSession, useMe, useRefreshAuth } from "../lib/auth";
import { formatAgo, formatDate, localDate } from "../lib/tracker";
import { flushUndo } from "../lib/undo";
import { useUnsaved } from "../lib/unsaved";
import { Activity, DeleteAccount, Email } from "./settings/Account";
import { SettingsLayout } from "./settings/SettingsLayout";

export function SecurityPage() {
  const [params] = useSearchParams();
  return (
    <SettingsLayout at="security" sub="How you sign in, and where you're signed in now.">
      {params.get("welcome") ? (
        <Notice tone="success">Your account is ready. Next, turn on two-step sign-in below.</Notice>
      ) : null}
      {params.get("sso_error") ? <Notice>{ssoErrorMessage(params.get("sso_error"))}</Notice> : null}
      <TwoStep />
      <SingleSignOn />
      <Email />
      <Password />
      <Devices />
      <Activity />
      <DeleteAccount />
    </SettingsLayout>
  );
}

// --- Two-step sign-in ----------------------------------------------------------------------

type MfaStep = "idle" | "password" | "scan" | "codes";

function TwoStep() {
  const me = useMe();
  const status = useAuthStatus();
  const refresh = useRefreshAuth();
  const [step, setStep] = useState<MfaStep>("idle");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<MfaSetup | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [mode, setMode] = useState<"none" | "regen" | "disable">("none");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!setup) return;
    let live = true;
    QRCode.toDataURL(setup.otpauth_uri, { margin: 1, width: 200, errorCorrectionLevel: "M" })
      .then((url) => live && setQr(url))
      .catch(() => live && setQr(null));
    return () => {
      live = false;
    };
  }, [setup]);

  function reset() {
    setStep("idle");
    setMode("none");
    setPassword("");
    setCode("");
    setSetup(null);
    setQr(null);
    setError(null);
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const enabled = me.data?.mfa_enabled ?? false;

  const startSetup = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setSetup(await api<MfaSetup>("/auth/mfa/setup", { method: "POST", body: { password } }));
      setPassword("");
      setStep("scan");
    });
  };

  const confirmSetup = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res = await api<{ recovery_codes: string[] }>("/auth/mfa/enable", { method: "POST", body: { code } });
      setCodes(res.recovery_codes);
      setStep("codes");
      setSetup(null);
      setCode("");
    });
  };

  const submitManage = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (mode === "disable") {
        await api("/auth/mfa/disable", { method: "POST", body: { password, code } });
        reset();
        await refresh();
      } else {
        const res = await api<{ recovery_codes: string[] }>("/auth/mfa/recovery-codes", {
          method: "POST",
          body: { password, code },
        });
        setCodes(res.recovery_codes);
        setMode("none");
        setPassword("");
        setCode("");
        setStep("codes");
      }
    });
  };

  if (me.isPending) return <FullPageLoader />;
  if (!me.data) return <LoadError error={me.error} onRetry={me.refetch} />;
  return (
    <SettingRow title="Two-step sign-in" hint="A code from an authenticator app each time you sign in.">
      {error ? <Notice>{error}</Notice> : null}

      {step === "codes" && codes ? (
        <RecoveryCodes
          codes={codes}
          onDone={async () => {
            setCodes(null);
            reset();
            await refresh();
          }}
        />
      ) : !enabled && !me.data.has_password ? (
        <p>
          You sign in with {status.data?.sso.label ?? "single sign-on"}, which has its own two-step setting. Turn it on
          there. To use two-step here, set a password below first.
        </p>
      ) : !enabled && step === "idle" ? (
        <div className="next row-between">
          <div>
            <p className="strong">Off. Your vault holds your whole work history.</p>
            <p className="small">Works with Aegis, 2FAS or 1Password.</p>
          </div>
          <Button onClick={() => setStep("password")}>Turn on</Button>
        </div>
      ) : !enabled && step === "password" ? (
        <form className="stack narrow" onSubmit={startSetup}>
          <Field
            label="Confirm your password"
            type="password"
            autoComplete="current-password"
            required
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <div className="row">
            <Button type="submit" busy={busy}>
              Continue
            </Button>
            <Button type="button" variant="ghost" onClick={reset}>
              Cancel
            </Button>
          </div>
        </form>
      ) : !enabled && step === "scan" && setup ? (
        <form className="mfa-setup" onSubmit={confirmSetup}>
          <div className="qr-box">
            {qr ? <img src={qr} alt="QR code to add CareerLine to your authenticator app" width={200} height={200} /> : null}
          </div>
          <div className="stack">
            <ol className="steps">
              <li>Scan the picture with your authenticator app.</li>
              <li>
                Can&apos;t scan? Enter this key instead:
                <code className="secret" aria-label="Setup key">
                  {setup.secret.match(/.{1,4}/g)?.join(" ")}
                </code>
              </li>
              <li>Enter the 6 digits the app shows.</li>
            </ol>
            <Field
              label="Code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              className="code-input"
              required
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            />
            <div className="row">
              <Button type="submit" busy={busy} disabled={code.length !== 6}>
                Turn on
              </Button>
              <Button type="button" variant="ghost" onClick={reset}>
                Cancel
              </Button>
            </div>
          </div>
        </form>
      ) : enabled && mode === "none" ? (
        <div className="set-line">
          <div>
            <p className="strong text-ok">On</p>
            <p className="muted small">You&apos;re asked for a code after your password.</p>
          </div>
          <div className="row">
            <Button variant="secondary" onClick={() => setMode("regen")}>
              New recovery codes
            </Button>
            <Button variant="ghost" onClick={() => setMode("disable")}>
              Turn off
            </Button>
          </div>
        </div>
      ) : enabled ? (
        <form className="stack narrow" onSubmit={submitManage}>
          <p>
            {mode === "disable"
              ? "Turning this off makes your account easier to break into."
              : "Your old recovery codes will stop working."}
          </p>
          <Field
            label="Password"
            type="password"
            autoComplete="current-password"
            required
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Field
            label="Code from your app, or a recovery code"
            autoComplete="one-time-code"
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <div className="row">
            <Button type="submit" busy={busy} variant={mode === "disable" ? "danger" : "primary"}>
              {mode === "disable" ? "Turn off" : "Make new codes"}
            </Button>
            <Button type="button" variant="ghost" onClick={reset}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
    </SettingRow>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  // They're shown once, so leaving the page before saving them asks first.
  const { release } = useUnsaved(true);
  const text = `CareerLine recovery codes\nEach code works once.\n\n${codes.join("\n")}\n`;

  return (
    <div className="stack">
      <Notice tone="info">
        Save these recovery codes somewhere safe, such as a password manager. Each one works once, and this is
        the only time they're shown.
      </Notice>
      <ul className="codes" aria-label="Recovery codes">
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ul>
      <div className="row">
        <CopyButton text={text} label="Copy recovery codes" size="md" />
        <Button
          variant="secondary"
          onClick={() => saveBlob(new Blob([text], { type: "text/plain" }), "careerline-recovery-codes.txt")}
        >
          Download
        </Button>
        <Button
          onClick={() => {
            release();
            onDone();
          }}
        >
          I&apos;ve saved them
        </Button>
      </div>
    </div>
  );
}

// --- Sessions --------------------------------------------------------------------------

function describeAgent(ua: string | null): string {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "Browser";
  const os = /Windows/.test(ua)
    ? "Windows"
    : /Android/.test(ua)
      ? "Android"
      : /iPhone|iPad/.test(ua)
        ? "iOS"
        : /Mac OS X/.test(ua)
          ? "macOS"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return os ? `${browser} on ${os}` : browser;
}

function Devices() {
  const qc = useQueryClient();
  const sessions = useQuery({
    queryKey: ["auth", "sessions"],
    queryFn: () => api<SessionInfo[]>("/auth/sessions"),
  });
  const forget = useForgetSession();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function revoke(s: SessionInfo) {
    setError(null);
    setBusy(s.id);
    try {
      if (s.current) await flushUndo();
      await api(`/auth/sessions/${encodeURIComponent(s.id)}`, { method: "DELETE" });
      if (s.current) {
        await forget();
      } else {
        await qc.invalidateQueries({ queryKey: ["auth", "sessions"] });
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <SettingRow title="Signed-in devices" hint="Sign out anything you don't recognize.">
      {error ? <Notice>{error}</Notice> : null}
      {sessions.isPending ? <Placeholder label="Loading devices" /> : null}
      {sessions.isError && !sessions.data ? <LoadError error={sessions.error} onRetry={sessions.refetch} /> : null}
      <StaleNotice query={sessions} />
      {sessions.data ? (
        <ul className="rows">
          {sessions.data.map((s) => {
            const device = describeAgent(s.user_agent);
            return (
              <li key={s.id}>
                <div className="grow">
                  <div className="row-title">{device}</div>
                  <div className="muted small">
                    {s.current ? "This device, active now" : `Last active ${formatAgo(s.last_seen_at)}`},{" "}
                    {s.ip ?? "unknown address"}
                  </div>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={s.current ? "Sign out" : `Sign out ${device}, last active ${formatAgo(s.last_seen_at)}`}
                  busy={busy === s.id}
                  disabled={busy !== null}
                  onClick={() => void revoke(s)}
                >
                  Sign out
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </SettingRow>
  );
}

// --- Single sign-on and password ------------------------------------------------------------

interface Identity {
  id: string;
  issuer: string;
  email: string;
  created_at: string;
  last_login_at: string | null;
}

function SingleSignOn() {
  const status = useAuthStatus();
  const me = useMe();
  const qc = useQueryClient();
  const enabled = Boolean(status.data?.sso?.enabled);
  const ids = useQuery({
    queryKey: ["auth", "identities"],
    queryFn: () => api<Identity[]>("/auth/oidc/identities"),
    enabled,
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!enabled || !status.data) return null;
  const label = status.data.sso.label;

  async function link() {
    setBusy(true);
    setError(null);
    try {
      const { url } = await api<{ url: string }>("/auth/oidc/start", {
        method: "POST",
        body: { purpose: "link", next: "/settings/security" },
      });
      window.location.assign(url);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  async function unlink(id: string) {
    setError(null);
    try {
      await api(`/auth/oidc/identities/${id}`, { method: "DELETE" });
      await qc.invalidateQueries({ queryKey: ["auth", "identities"] });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <SettingRow title="Single sign-on" hint={`Sign in with ${label} instead of your password.`}>
      {error ? <Notice>{error}</Notice> : null}
      {ids.isPending ? <Placeholder rows={1} label="Loading linked accounts" /> : null}
      {ids.isError && !ids.data ? <LoadError error={ids.error} onRetry={ids.refetch} /> : null}
      {ids.data?.length ? (
        <ul className="rows">
          {ids.data.map((i) => (
            <li key={i.id}>
              <div className="grow">
                <div className="row-title">{i.email || "Linked account"}</div>
                <div className="muted small">
                  {i.last_login_at ? `Last used ${formatDate(localDate(i.last_login_at))}` : "Not used yet"}
                </div>
              </div>
              <Button variant="ghost" size="sm" aria-label={`Unlink ${i.email || "account"}`} onClick={() => void unlink(i.id)}>
                Unlink
              </Button>
            </li>
          ))}
        </ul>
      ) : ids.data ? (
        <p className="muted">No {label} account is linked yet.</p>
      ) : null}
      {me.data && !me.data.has_password ? (
        <p className="muted">
          This account signs in only with {label}. Set a password below to have a second way in.
        </p>
      ) : null}
      <div>
        <Button variant="secondary" busy={busy} onClick={() => void link()}>
          Link a {label} account
        </Button>
      </div>
    </SettingRow>
  );
}

function Password() {
  const me = useMe();
  const hasPassword = me.data?.has_password !== false;
  const qc = useQueryClient();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(false);
    setErrs({});
    if (next !== confirm) {
      setErrs({ confirm: "The two new passwords don't match." });
      return;
    }
    setBusy(true);
    try {
      await api("/auth/password", {
        method: "POST",
        body: hasPassword ? { current_password: current, new_password: next } : { new_password: next },
      });
      if (!hasPassword) await qc.invalidateQueries({ queryKey: ["auth", "me"] });
      setCurrent("");
      setNext("");
      setConfirm("");
      setDone(true);
      setOpen(false);
      await qc.invalidateQueries({ queryKey: ["auth", "sessions"] });
      await qc.invalidateQueries({ queryKey: ["auth", "activity"] });
    } catch (err) {
      setErrs(fieldErrors(err));
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function close() {
    setOpen(false);
    setError(null);
    setErrs({});
    setCurrent("");
    setNext("");
    setConfirm("");
  }

  return (
    <SettingRow
      title="Password"
      hint={
        hasPassword
          ? "Changing it signs out every other device."
          : "Optional. Lets you sign in without single sign-on. Works within 10 minutes of signing in."
      }
    >
      {done ? <Notice tone="success">{hasPassword ? "Password changed." : "Password set."}</Notice> : null}
      {open ? (
        <form className="stack narrow" onSubmit={onSubmit}>
          {error ? <Notice>{error}</Notice> : null}
          {hasPassword ? (
            <Field
              label="Current password"
              type="password"
              autoComplete="current-password"
              required
              autoFocus
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
          ) : null}
          <Field
            label="New password"
            type="password"
            autoComplete="new-password"
            required
            minLength={12}
            hint="At least 12 characters."
            value={next}
            error={errs.new_password}
            onChange={(e) => setNext(e.target.value)}
          />
          <Field
            label="New password again"
            type="password"
            autoComplete="new-password"
            required
            value={confirm}
            error={errs.confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
          <div className="row">
            <Button type="submit" busy={busy}>
              Save password
            </Button>
            <Button type="button" variant="ghost" onClick={close}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="set-line">
          <span>{hasPassword ? "Use at least 12 characters" : "No password yet"}</span>
          <Button
            variant="secondary"
            onClick={() => {
              setDone(false);
              setOpen(true);
            }}
          >
            {hasPassword ? "Change password" : "Set a password"}
          </Button>
        </div>
      )}
    </SettingRow>
  );
}
