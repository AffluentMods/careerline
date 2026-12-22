// SPDX-License-Identifier: Apache-2.0
import { useState } from "react";
import { ConfirmIdentity } from "../../components/ConfirmIdentity";
import { LoadError, Placeholder, StaleNotice } from "../../components/Load";
import { Button, FullPageLoader, Notice, SettingRow } from "../../components/ui";
import { ApiError, errorMessage, type AuthStatus, type User } from "../../lib/api";
import { useAuthStatus, useMe } from "../../lib/auth";
import {
  downloadExport,
  formatBytes,
  IMPORT_LIMIT_MB,
  importSummary,
  useBackupNow,
  useBackups,
  useImport,
  type BackupStatus,
  type ImportResult,
} from "../../lib/data";
import { formatDay, formatTime, localDate } from "../../lib/tracker";
import { SettingsLayout } from "./SettingsLayout";

export function DataPage() {
  const me = useMe();
  const status = useAuthStatus();
  return (
    <SettingsLayout at="data" sub="Take everything with you, or move to another server.">
      {me.data && status.data ? (
        <>
          {me.data.is_owner ? <Backups /> : null}
          <Export user={me.data} status={status.data} />
          <Import user={me.data} status={status.data} />
        </>
      ) : me.isError || status.isError ? (
        <LoadError
          error={me.error ?? status.error}
          onRetry={() => {
            void me.refetch();
            void status.refetch();
          }}
        />
      ) : (
        <FullPageLoader />
      )}
    </SettingsLayout>
  );
}

function needsReauth(err: unknown): boolean {
  return err instanceof ApiError && err.code === "reauth_required";
}

function Export({ user, status }: { user: User; status: AuthStatus }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function run() {
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      await downloadExport();
      setConfirming(false);
      setDone(true);
    } catch (err) {
      if (needsReauth(err)) setConfirming(true);
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingRow title="Export" hint="Everything as one .zip, with your files.">
      <div className="set-line">
        <span>
          Contact details and files are <strong>not encrypted</strong> in the export. Keep it somewhere safe.
        </span>
        {confirming ? null : (
          <Button variant="secondary" busy={busy} onClick={() => void run()}>
            Download export
          </Button>
        )}
      </div>
      {confirming ? (
        <ConfirmIdentity
          user={user}
          status={status}
          action="export your data"
          onConfirmed={() => {
            // Back to the button first, so it can show the progress.
            setConfirming(false);
            void run();
          }}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
      {error ? <Notice>{error}</Notice> : null}
      {busy ? (
        <p className="muted" role="status">
          Putting your export together. With many files this takes a while.
        </p>
      ) : null}
      {done ? <Notice tone="success">Your export is downloading.</Notice> : null}
      <p className="muted small">
        Passwords, two-step sign-in, AI keys, source keys and notification addresses are left out.
      </p>
    </SettingRow>
  );
}

function Import({ user, status }: { user: User; status: AuthStatus }) {
  const imp = useImport();
  const [file, setFile] = useState<File | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);

  async function run() {
    if (!file) return;
    setResult(null);
    try {
      setResult(await imp.mutateAsync(file));
      setConfirming(false);
      setFile(null);
    } catch (err) {
      if (needsReauth(err)) setConfirming(true);
    }
  }

  return (
    <SettingRow title="Import" hint="From another CareerLine. This account must be empty.">
      <div className="set-line">
        <span>{file ? `${file.name}, ${formatBytes(file.size)}` : `A .zip export, up to ${IMPORT_LIMIT_MB} MB`}</span>
        <label className="btn btn-secondary file-btn">
          Choose export
          <input
            type="file"
            accept=".zip,application/zip"
            className="sr-only"
            disabled={imp.isPending}
            onChange={(e) => {
              setConfirming(false);
              setFile(e.target.files?.[0] ?? null);
              setResult(null);
              imp.reset();
            }}
          />
        </label>
      </div>
      {file && !confirming ? (
        <div className="panel stack">
          <p>
            Import <strong>{file.name}</strong> into this account? Everything in it is added as new records. Job sources
            come in turned off.
          </p>
          <div className="row">
            <Button busy={imp.isPending} onClick={() => void run()}>
              Import
            </Button>
            <Button variant="ghost" disabled={imp.isPending} onClick={() => setFile(null)}>
              Cancel
            </Button>
          </div>
          {imp.isPending ? (
            <p className="muted" role="status">
              Importing. Keep this page open until it&apos;s done.
            </p>
          ) : null}
        </div>
      ) : null}
      {confirming ? (
        <ConfirmIdentity
          user={user}
          status={status}
          action="import data"
          onConfirmed={() => {
            // Back to the button first, so it can show the progress.
            setConfirming(false);
            void run();
          }}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
      {imp.error && !needsReauth(imp.error) ? <Notice>{errorMessage(imp.error)}</Notice> : null}
      {result ? (
        <Notice tone="success">
          Imported {importSummary(result)}.
          {result.notes.length ? (
            <ul className="bullets">
              {result.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          ) : null}
        </Notice>
      ) : null}
    </SettingRow>
  );
}

function Backups() {
  const backups = useBackups(true);
  return (
    <SettingRow title="Backups" hint="Encrypted copies of the whole database. Only the owner sees this.">
      {backups.isPending ? <Placeholder rows={2} label="Loading backups" /> : null}
      {backups.isError && !backups.data ? <LoadError error={backups.error} onRetry={backups.refetch} /> : null}
      <StaleNotice query={backups} />
      {backups.data?.enabled === false ? (
        <div className="ask">
          <p className="due">Backups are off</p>
          <p>
            Start CareerLine with <code>start.ps1</code>, or set <code>CAREERLINE_BACKUP_DIR</code> to a folder, ideally
            on another disk, and restart.
          </p>
        </div>
      ) : null}
      {backups.data?.enabled ? <BackupList b={backups.data} /> : null}
    </SettingRow>
  );
}

function BackupList({ b }: { b: BackupStatus }) {
  const now = useBackupNow();
  const files = [...b.files].sort((x, y) => y.created_at.localeCompare(x.created_at));
  const when = (iso: string) => {
    const time = new Date(iso);
    return `${formatDay(localDate(iso))}, ${formatTime(`${time.getHours()}:${time.getMinutes()}`)}`;
  };
  const newest = b.last_success_at ?? files[0]?.created_at;
  return (
    <>
      {b.last_job_status === "failed" ? <Notice>The last backup failed: {b.last_job_error}</Notice> : null}
      {b.stale && b.last_job_status !== "failed" ? (
        <Notice>
          There&apos;s been no good backup for longer than planned. Choose &quot;Back up now&quot;, and check that
          CareerLine keeps running.
        </Notice>
      ) : null}
      {b.copy_error ? <Notice>The second copy failed: {b.copy_error}</Notice> : null}
      <div className="set-line">
        <div>
          <p className="strong">{newest ? `Last backup: ${when(newest)}` : "No backups yet"}</p>
          <p className="muted small">
            Every {b.interval_hours} hours, keeping the newest {b.keep}
          </p>
        </div>
        <Button
          variant="secondary"
          busy={now.isPending || b.last_job_status === "queued" || b.last_job_status === "running"}
          onClick={() => now.mutate()}
        >
          Back up now
        </Button>
      </div>
      {now.error ? <Notice>{errorMessage(now.error)}</Notice> : null}
      <p>
        Saved to <code>{b.directory}</code>, encrypted with a key from <code>{b.key_source}</code>. Keep a copy of your{" "}
        <code>.env</code> file somewhere else, or the backups can&apos;t be opened.
      </p>
      {b.copy_directory ? (
        <p>
          Every backup is also copied to <code>{b.copy_directory}</code>.
        </p>
      ) : b.copy_directory === "" ? (
        <p className="muted small">
          A disk can fail. Set <code>CAREERLINE_BACKUP_COPY_DIR</code> to a folder on another disk to keep a second copy.
        </p>
      ) : null}
      {files.length ? (
        <details>
          <summary>
            {files.length === 1 ? "See the backup file" : `See all ${files.length} backup files`}
          </summary>
          <ul className="rows tight">
            {files.map((f) => (
              <li key={f.name}>
                <code className="grow">{f.name}</code>
                <span className="muted small">
                  {when(f.created_at)}, {formatBytes(f.size)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <p className="muted small">
        To restore one, see &quot;Backups and restore&quot; in the docs (<code>python -m careerline.data restore</code>).
      </p>
    </>
  );
}
