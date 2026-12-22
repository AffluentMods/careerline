// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { AuthLayout } from "../components/AuthLayout";
import { ServerDown } from "../components/ServerDown";
import { Button, Field, FullPageLoader, Notice } from "../components/ui";
import { ApiError, api, errorMessage } from "../lib/api";
import { useAuthStatus, useSignedIn, useSignOut } from "../lib/auth";
import { safeNext, withNext } from "../lib/next";

export function MfaChallengePage() {
  const status = useAuthStatus();
  const signedIn = useSignedIn();
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  const signOut = useSignOut();
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (status.isPending) return <FullPageLoader />;
  if (!status.data) return <ServerDown query={status} />;
  if (status.data.session === "active") return <Navigate to={next} replace />;
  if (status.data.session !== "mfa_pending") return <Navigate to={withNext("/login", next)} replace />;

  async function verify(entered: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api("/auth/mfa/verify", { method: "POST", body: { code: entered } });
      await signedIn();
      navigate(next, { replace: true });
    } catch (err) {
      if (err instanceof ApiError && (err.code === "mfa_locked" || err.code === "unauthenticated")) {
        await signedIn();
        navigate(withNext("/login", next), { replace: true });
        return;
      }
      setError(errorMessage(err));
      setCode("");
      setBusy(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (code.length >= 6) void verify(code);
  }

  return (
    <AuthLayout
      title={useRecovery ? "Use a recovery code" : "Enter your code"}
      subtitle={
        useRecovery
          ? "One of the codes you saved when you turned on two-step sign-in. Each works once."
          : "The 6 digits from your authenticator app."
      }
      footer={
        <div className="row-between">
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              setUseRecovery((v) => !v);
              setCode("");
              setError(null);
            }}
          >
            {useRecovery ? "Use your authenticator app" : "Use a recovery code"}
          </button>
          <button type="button" className="link-btn" onClick={() => void signOut()}>
            Cancel sign-in
          </button>
        </div>
      }
    >
      <form className="stack" onSubmit={onSubmit} noValidate>
        {error ? <Notice>{error}</Notice> : null}
        {useRecovery ? (
          <>
            <Field
              key="recovery"
              label="Recovery code"
              name="code"
              autoComplete="off"
              spellCheck={false}
              placeholder="xxxx-xxxx-xxxx"
              required
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
            <Button type="submit" busy={busy} className="btn-block" disabled={code.length < 6}>
              Sign in
            </Button>
          </>
        ) : (
          <Field
            key="totp"
            label="Code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={6}
            className="code-input"
            required
            autoFocus
            readOnly={busy}
            hint={<span role="status">{busy ? "Checking the code" : "Signs you in as soon as all 6 are in."}</span>}
            value={code}
            onChange={(e) => {
              const digits = e.target.value.replace(/\D/g, "").slice(0, 6);
              setCode(digits);
              if (digits.length === 6) void verify(digits);
            }}
          />
        )}
      </form>
    </AuthLayout>
  );
}
