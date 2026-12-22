// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { AuthLayout } from "../components/AuthLayout";
import { ServerDown } from "../components/ServerDown";
import { Button, Field, FullPageLoader, Notice } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { useAuthStatus, useSignedIn } from "../lib/auth";
import { safeNext, withNext } from "../lib/next";
import { SsoButton } from "./Login";

const MIN_PASSWORD = 12;

export function RegisterPage({ firstRun = false }: { firstRun?: boolean }) {
  const status = useAuthStatus();
  const signedIn = useSignedIn();
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  // Where to go once the refreshed auth status shows we are signed in.
  const [afterSignup, setAfterSignup] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (status.isPending) return <FullPageLoader />;
  if (!status.data) return <ServerDown query={status} />;
  if (status.data.session === "active") return <Navigate to={afterSignup ?? next} replace />;
  if (!status.data.registration_open) return <Navigate to={withNext("/login", next)} replace />;
  if (firstRun && status.data.has_users) return <Navigate to="/register" replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < MIN_PASSWORD) {
      setError(`Password must be at least ${MIN_PASSWORD} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("The two passwords don't match.");
      return;
    }
    setBusy(true);
    try {
      await api("/auth/register", {
        method: "POST",
        body: { email, password, display_name: name },
      });
      setAfterSignup(firstRun ? "/settings/security?welcome=1" : next);
      await signedIn();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      title={firstRun ? "Set up CareerLine" : "Create your account"}
      subtitle={
        firstRun
          ? "You'll own this server. Sign-ups close after this unless you turn them on."
          : undefined
      }
      footer={
        firstRun ? null : (
          <span>
            Already have an account? <Link to={withNext("/login", next)}>Sign in</Link>
          </span>
        )
      }
    >
      <form className="stack" onSubmit={onSubmit} noValidate>
        {error ? <Notice>{error}</Notice> : null}
        <Field
          label="Name"
          name="name"
          autoComplete="name"
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Field
          label="Email"
          type="email"
          name="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Field
          label="Password"
          type="password"
          name="password"
          autoComplete="new-password"
          required
          minLength={MIN_PASSWORD}
          maxLength={256}
          hint={`At least ${MIN_PASSWORD} characters. A short phrase is easier to remember.`}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Field
          label="Password again"
          type="password"
          name="confirm"
          autoComplete="new-password"
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
        <Button type="submit" busy={busy} className="btn-block">
          {firstRun ? "Create owner account" : "Create account"}
        </Button>
        {firstRun && status.data.sso?.enabled ? (
          <>
            <p className="auth-or small">or</p>
            <SsoButton status={status.data} />
          </>
        ) : null}
      </form>
    </AuthLayout>
  );
}
