// SPDX-License-Identifier: Apache-2.0
/** The account itself: its email address, what happened on it lately, and deleting it. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ConfirmIdentity } from "../../components/ConfirmIdentity";
import { LoadError, Placeholder, StaleNotice } from "../../components/Load";
import { Button, Field, Notice, SettingRow } from "../../components/ui";
import { api, ApiError, errorMessage, fieldErrors, type ActivityEntry, type User } from "../../lib/api";
import { meKey, useAuthStatus, useForgetSession, useMe } from "../../lib/auth";
import { reauthWithPassword } from "../../lib/data";
import { useDraft } from "../../lib/drafts";
import { formatAgoTime } from "../../lib/tracker";
import { flushUndo } from "../../lib/undo";

const needsReauth = (err: unknown) => err instanceof ApiError && err.code === "reauth_required";

/** Runs something that needs a fresh sign-in: with the password from the form, or single sign-on after being asked. */
function useConfirmed(user: User) {
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);

  async function run(password: string, action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setAsking(false);
    try {
      if (user.has_password) await reauthWithPassword(password);
      await action();
    } catch (err) {
      if (needsReauth(err)) setAsking(true);
      else setError(err);
    } finally {
      setBusy(false);
    }
  }
  return { run, error, setError, busy, asking, setAsking };
}

export function Email() {
  const me = useMe();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  if (!me.data) return null;
  return (
    <SettingRow title="Email" hint="What you sign in with. Changing it signs out every other device.">
      {done ? <Notice tone="success">Email changed. Use the new one the next time you sign in.</Notice> : null}
      {open ? (
        <EmailForm
          user={me.data}
          onDone={() => {
            setDone(true);
            setOpen(false);
          }}
          onCancel={() => setOpen(false)}
        />
      ) : (
        <div className="set-line">
          <span>{me.data.email}</span>
          <Button
            variant="secondary"
            onClick={() => {
              setDone(false);
              setOpen(true);
            }}
          >
            Change email
          </Button>
        </div>
      )}
    </SettingRow>
  );
}

function EmailForm({ user, onDone, onCancel }: { user: User; onDone: () => void; onCancel: () => void }) {
  const qc = useQueryClient();
  const status = useAuthStatus();
  // Kept through the trip to single sign-on and back.
  const draft = useDraft("settings-email", "", { ask: false });
  const [password, setPassword] = useState("");
  const confirmed = useConfirmed(user);
  const errs = fieldErrors(confirmed.error);

  function submit(e: FormEvent) {
    e.preventDefault();
    void confirmed.run(password, async () => {
      const next = await api<User>("/auth/email", { method: "POST", body: { email: draft.value.trim(), password } });
      draft.done();
      qc.setQueryData(meKey, next);
      void qc.invalidateQueries({ queryKey: ["auth"] });
      onDone();
    });
  }

  return (
    <>
      <form className="stack narrow" onSubmit={submit}>
        <p className="muted">Now: {user.email}</p>
        <Field
          label="New email"
          type="email"
          autoComplete="email"
          required
          autoFocus
          maxLength={320}
          value={draft.value}
          error={errs.email}
          onChange={(e) => draft.set(e.target.value)}
        />
        {user.has_password ? (
          <Field
            label="Your password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        ) : null}
        {confirmed.error ? <Notice>{errorMessage(confirmed.error)}</Notice> : null}
        {confirmed.asking ? null : (
          <div className="row">
            <Button type="submit" busy={confirmed.busy}>
              Save email
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                draft.reset();
                onCancel();
              }}
            >
              Cancel
            </Button>
          </div>
        )}
      </form>
      {confirmed.asking && status.data ? (
        <ConfirmIdentity
          user={user}
          status={status.data}
          action="change your email"
          returnTo="/settings/security"
          onConfirmed={() => confirmed.setAsking(false)}
          onCancel={() => confirmed.setAsking(false)}
        />
      ) : null}
    </>
  );
}

const SHOWN = 8;

export function Activity() {
  const log = useQuery({
    queryKey: ["auth", "activity"],
    queryFn: () => api<ActivityEntry[]>("/auth/activity?limit=50"),
  });
  const [all, setAll] = useState(false);
  const rows = log.data ?? [];
  return (
    <SettingRow title="Recent activity" hint="Sign-ins and changes to your account. If something isn't you, change your password.">
      {log.isPending ? <Placeholder label="Loading activity" /> : null}
      {log.isError && !log.data ? <LoadError error={log.error} onRetry={log.refetch} /> : null}
      <StaleNotice query={log} />
      {log.data && !rows.length ? <p className="muted">Nothing yet.</p> : null}
      {rows.length ? (
        <ul className="rows tight" aria-label="Recent activity">
          {(all ? rows : rows.slice(0, SHOWN)).map((a, i) => (
            <li key={`${a.at}-${i}`}>
              <span className="grow">{a.label}</span>
              <span className="muted small">
                {formatAgoTime(a.at)}, {a.ip ?? "unknown address"}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {rows.length > SHOWN && !all ? (
        <button type="button" className="link-btn" onClick={() => setAll(true)}>
          Show all {rows.length}
        </button>
      ) : null}
    </SettingRow>
  );
}

export function DeleteAccount() {
  const me = useMe();
  const [open, setOpen] = useState(false);
  if (!me.data) return null;
  return (
    <SettingRow title="Delete account" hint="Removes everything: vault, jobs, applications and files.">
      {open ? (
        <DeleteForm user={me.data} onCancel={() => setOpen(false)} />
      ) : (
        <div className="set-line">
          <span>
            This can&apos;t be undone. <Link to="/settings/data">Export your data</Link> first if you want to keep it.
          </span>
          <Button variant="secondary" onClick={() => setOpen(true)}>
            Delete account
          </Button>
        </div>
      )}
    </SettingRow>
  );
}

function DeleteForm({ user, onCancel }: { user: User; onCancel: () => void }) {
  const status = useAuthStatus();
  const forget = useForgetSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const confirmed = useConfirmed(user);
  const matches = email.trim().toLowerCase() === user.email.toLowerCase();

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!matches) return;
    void confirmed.run(password, async () => {
      await flushUndo();
      await api<void>("/auth/account", { method: "DELETE", body: { confirm_email: email.trim() } });
      await forget();
    });
  }

  return (
    <>
      <form className="stack narrow" onSubmit={submit}>
        <p>
          Your account and everything in it is deleted right away. Copies in the server&apos;s backups go away as those
          expire.
        </p>
        <Field
          label={`Type ${user.email} to confirm`}
          autoComplete="off"
          spellCheck={false}
          required
          autoFocus
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        {user.has_password ? (
          <Field
            label="Your password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        ) : null}
        {confirmed.error ? <Notice>{errorMessage(confirmed.error)}</Notice> : null}
        {confirmed.asking ? null : (
          <div className="row">
            <Button type="submit" variant="danger" busy={confirmed.busy} disabled={!matches}>
              Delete my account
            </Button>
            <Button type="button" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        )}
      </form>
      {confirmed.asking && status.data ? (
        <ConfirmIdentity
          user={user}
          status={status.data}
          action="delete your account"
          returnTo="/settings/security"
          onConfirmed={() => confirmed.setAsking(false)}
          onCancel={() => confirmed.setAsking(false)}
        />
      ) : null}
    </>
  );
}
