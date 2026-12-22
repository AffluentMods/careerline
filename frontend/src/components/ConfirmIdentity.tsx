// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { errorMessage, type AuthStatus, type User } from "../lib/api";
import { reauthWithPassword, reauthWithSso } from "../lib/data";
import { Button, Field, Notice } from "./ui";

/** Ask for the password (or a fresh single sign-on) before a sensitive action. */
export function ConfirmIdentity({
  user,
  status,
  action,
  onConfirmed,
  onCancel,
  returnTo = "/settings/data",
}: {
  user: User;
  status: AuthStatus;
  action: string;
  onConfirmed: () => void;
  onCancel: () => void;
  /** Where single sign-on brings the user back to. */
  returnTo?: string;
}) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await reauthWithPassword(password);
      setPassword("");
      onConfirmed();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function signInAgain() {
    setBusy(true);
    try {
      await reauthWithSso(returnTo);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  if (!user.has_password) {
    return (
      <div className="panel stack" role="group" aria-label="Confirm it's you">
        <p>
          To {action}, confirm it&apos;s you by signing in again with {status.sso.label}. You&apos;ll come back here.
        </p>
        {error ? <Notice>{error}</Notice> : null}
        <div className="row">
          <Button busy={busy} onClick={() => void signInAgain()}>
            Continue with {status.sso.label}
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }
  return (
    <form className="panel stack" onSubmit={submit} aria-label="Confirm it's you">
      <p>To {action}, enter your password again.</p>
      {error ? <Notice>{error}</Notice> : null}
      <Field
        label="Password"
        type="password"
        autoComplete="current-password"
        required
        autoFocus
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <div className="row">
        <Button type="submit" busy={busy} disabled={!password}>
          Confirm
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
