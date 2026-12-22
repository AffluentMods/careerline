# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **Undo.** Deleting something, or dismissing a job, can be taken back for a few seconds.
- **Unfinished forms are kept.** If you leave or reload part way through a form, what you typed is still there. It stays in your browser and is cleared when you save or sign out.
- **Jobs**: select several at once to save or dismiss them, sort and search with an address you can bookmark or share between your devices, and load long lists a page at a time.
- **Interview alerts.** A notification before each interview, and before reminders that have a time (one hour by default). Settings, Notifications.
- **What changed on a job**: reopened, pay added or changed, and a new closing date show on the job and in the digest.
- **Distance for most U.S. jobs.** City locations are looked up in a list that comes with CareerLine (public domain, from the Census Bureau).
- **Calendar file.** Download your interviews, reminders, and deadlines as an .ics file for any calendar app.
- **What I sent.** Moving an application to Applied can save an exact PDF copy of the resume and cover letter you used.
- **Edit resumes further**: add a line from your vault or your own words, move lines and sections, hide a line and bring it back, and rename a document. Versions for the same job are numbered.
- **Account**: change your sign-in email, delete your account and everything in it, and see recent security activity. The person who runs the server can reset a forgotten password with `python -m careerline.auth reset-password` ([operations](docs/operations.md)).
- **A second copy of each backup** in another folder, such as a network drive (`CAREERLINE_BACKUP_COPY_DIR`), and a notification to the owner when a backup fails.
- **Your own AI prices** for models CareerLine has no price for, so the monthly budget works with any provider.

### Security
- The rate limits on sign-in and two-step codes hold when many requests arrive at once, a two-step or recovery code can't be used twice at the same moment, and answers say when to try again.
- Changing the AI provider or its address removes the saved key, so a key is never sent to a different company.
- A request that is redirected to another site no longer takes its keys with it, each request has an overall time limit, and sites that forbid automated visits stay off limits when a link redirects to them.
- Error pages carry the same security headers as every other page.
- Backups are encrypted as they are written; nothing unencrypted touches the disk.
- The assistant's proposals show the complete text of everything that would be saved.
- Every change is scanned for secrets, build steps and base images are pinned, and dependencies are updated by a weekly check.

### Fixed
- **The fact check catches more**: numbers written as words, changed units, and facts that were edited after a document was written. Lines like that must be looked at again before export.
- PDFs show accented, Greek, and Cyrillic letters. Chinese, Japanese, Korean, Hebrew, and Arabic text needs the Word file, and CareerLine says so.
- Two different openings with the same title in the same city are no longer merged into one, and the same job in "Seattle" and "Seattle, WA" is.
- Jobs taken off a company's own board are marked closed, jobs past their closing date leave your matches, and a closed job that comes back is reopened.
- Pay, clearance, and work mode are read more carefully ("no clearance required", "not remote").
- A score that rests on very little text is marked as limited and never shows as a strong match.
- One slow or broken source, job, or alert no longer holds up the rest, and a source that fails says why.
- "Today" follows your time zone everywhere, including for due dates and AI agents.
- An application with an interview or follow-up ahead is no longer listed as gone quiet.
- When your session ends you're asked to sign in and brought back to where you were.
- An export made by an older version no longer brings every job in a second time after it's imported.
- Workday career sites: when a site answers "slow down" (HTTP 429), CareerLine waits (as long as the site asks, up to a minute) and tries once more, and stops opening job pages for that run instead of failing the source. Sources added at the same moment no longer fail together.
- A new source left with its default name ("Workday career site (Boeing, MultiCare...)", "Greenhouse job board"...) is named after the company you enter.

### Upgrading
- Two database migrations (0015 for jobs and alerts, 0016 for documents and AI prices). They run automatically. Take a backup first.
- Fit scores show as out of date once and are worked out again. Some lines in documents you already have may be flagged by the stricter fact check.
- If you set a monthly AI budget for a model CareerLine has no price for, enter the price in Settings, AI. AI calls wait until you do.
- Daily cleanup now also removes notification logs after 180 days, AI call records after 400 days, and security activity after 2 years.

### Changed
- AI scores at most 50 new jobs per run and about 200 a day, newest first, so one large source can't use up a budget.
- **A redesigned interface on every screen, in light, dark, and phone layouts.** Each page opens with one sentence on where things stand and one main action, and forms open in a side drawer. Addresses and bookmarks keep working. What moved:
  - **Today** puts one thing to do first at the top, then this week, your pipeline, and new matches.
  - **Jobs**: Sources, Filters, and Employers are now under **Search setup**. Weak matches are grouped at the bottom of the list and can be dismissed together. "Why it fits" sets what the job asks for beside your proof.
  - **Tracker**: cards move by dragging or from their menu, which works with the keyboard and touch. Closed applications are folded away until you ask for them. An application shows its stages with dates, the next step, the timeline, and everything else under "For this job".
  - **Career Vault** is one page with an index. Drafts are asked about in plain sentences, and a resume can be dropped on the import page.
  - **Materials**: click a line on the page to see the facts behind it, then edit or remove it. The checks sit together under "Before you send it".
  - **Interview prep** shows the questions beside the story that fits each one. A prep can now be deleted.
  - **Insights** leads with a sentence about your real numbers. **Guide** shows one step at a time.
  - **Settings** has a section list. API keys are created with one of three levels: Read only, Suggest changes, or Full access. Existing keys with another mix keep it.
- **Your ZIP code sets home** in Filters, so you no longer look up coordinates. The list of U.S. ZIP codes comes with CareerLine (public domain, from the Census Bureau) and the lookup happens in your browser. Coordinates still work under Advanced.
- Search (Ctrl+K) also finds jobs, applications, reminders, and contacts.
- Dates and pay read the same everywhere ("Thursday, 1:30 PM", "$46 to $54 an hour").
- The Workday source says what it can see: a Workday sitemap lists the employer's 100 newest jobs, so it catches new postings as they appear, not every opening.

## [1.4.0] - 2026-12-03

### Added
- **Alert emails from GovernmentJobs (NEOGOV), Workday career sites, Microsoft Careers, and USAJOBS.** The "Job alert emails" source can now read these too, so city, county, and state jobs (City of Tacoma, Pierce County, King County, State of Washington, and others on GovernmentJobs) and Workday employers (Boeing, MultiCare, Nordstrom, and others) come in without scraping sites that forbid it. Pay (monthly and biweekly converted to yearly), job type, and closing dates are read when the email lists them, and the jobs merge with the same job found by other sources.

- **Is it still open?** Saved and tracked jobs are re-checked every 24 hours, and new jobs at or above your match threshold every 72 hours, where the site's robots.txt allows it. A job is marked closed when its page is gone (404/410), redirects to a general careers page, or says it's closed; the phrases are in a data file (`closed_markers.json`). Closed jobs get a **Closed** tab, and a tracked job's application gets a note instead of anything being deleted. Jobs on sites that forbid automated checks show "Not checked" with when they were last seen.
- **Closing-soon reminders**: 3 days and 1 day before a saved or tracked job's closing date, at your digest hour in your time zone, on your notification channels. On by default; turn off in Settings → Notifications.

- **Your own mail server for email notifications.** Settings → Notifications → Email now takes your own account (one-click settings for Gmail, Outlook.com, and Fastmail, or any SMTP server): server, port, STARTTLS or TLS, username, and app password, stored encrypted. The server's `CAREERLINE_SMTP_*` settings still work as the fallback. Emails are HTML (tables and inline styles, so they render in Gmail) with a plain-text copy.
- **A fuller morning digest** (6am by default): new matches since yesterday with score, employer type, location, pay, distance, and source; saved jobs closing within 7 days; jobs that closed; sources with errors; and what's due. **Send today's digest now** sends it straight away on one channel so you can see how it looks.
- **Workday career sites as a source** (Jobs → Sources → Workday career site). Paste an employer's career-site address (Boeing, MultiCare, Nordstrom...) and title keywords. CareerLine reads only what the site publishes for search engines, its sitemap and the job details on each matching job page, where robots.txt allows: at most 25 new pages per run, at most every 12 hours, and never a job it already has. Workday's internal API is never used. Workday's website terms discourage automated reading, so this is opt-in; alert emails remain the default for Workday employers.
- **Self-hosted ntfy** is documented and tested: a home-lab address like `http://192.168.1.20:8080/topic` works for the server owner, and the token field also takes `username:password`.
- **Employer types and job details in the score** (Jobs → Employers). Each job is tagged public, regulated, big tech, private, or staffing agency ("Contract via agency"), from your own employer list (seeded from your preferred companies), a built-in list (`employers.json`), the company name, or the posting text. Postings are also labeled contract / contract-to-hire / temporary / permanent, "or equivalent experience", eligible list, and the years of experience asked for (5+ is a stretch). Each has a weight you can change (public +10, regulated +6, agency −10 by default) that's added to the fit score, and the job's page shows how the score adds up ("+10 public employer", "−3 stretch: asks for 6+ years"). Changing the weights re-applies them to every job at once.

### Changed
- robots.txt is now read the way RFC 9309 and the big search engines read it: the most specific rule wins, not the first one in the file. A site that allows a whole section but disallows part of it is now respected everywhere CareerLine checks robots.txt (freshness checks, feeds, page imports, Workday).
- While the daily digest is on, closing-soon reminders are listed in it instead of sent as separate messages.
- New notification settings default to a 6am digest.
- Match alerts list each job's employer type, location, pay, distance, and source, and link to the job in CareerLine.
- Alert emails in an unknown layout, broken, or too large are skipped and counted, and the count shows under the source instead of failing the run. Messages over 2 MB are never downloaded.

### Upgrading
- Three database migrations (0012 for freshness checks and closing reminders, 0013 for your own mail server and the score adjustments, 0014 for the Workday source). They run automatically. Existing scores get their adjustments on the next scoring run, or straight away when you save Jobs → Employers.

## [1.3.0] - 2026-11-15

### Added
- **LinkedIn, Indeed, Glassdoor, ZipRecruiter, and Monster jobs through their alert emails.** A new "Job alert emails" source reads the job-alert emails those sites send you, over IMAP with TLS, and adds every job in them, with tracking codes removed from the links. The mailbox is opened read-only (nothing marked read, moved, or deleted), only those sites' alert senders are read, sender domains must match exactly, and the mail server is checked like any outbound request. Those sites are still never scraped.
- **Ten more job sources, no key needed:** company boards on Workable, SmartRecruiters, Recruitee, and Personio; remote boards Remotive, Remote OK, Himalayas, and Jobicy; Arbeitnow (Germany and Europe); and Hacker News "Who is hiring?". Boards that ask to be checked only a few times a day get a minimum interval.
- **Second-opinion review (AI).** AI-written resumes and cover letters get a second, independent pass that rewrites weak lines and lists what the job asks for that your facts support, and the real gaps. A rewrite is applied only if it passes the same fact check as the draft; ones that add unsupported numbers are discarded and listed. Run it on any document written for a job with "Get a second opinion".
- **Applicant tracking check.** Reads the exported PDF or Word file the way screening software does: whether your name and contact details come through as text, garbled characters, section order, page count, and keyword coverage against the posting, split into covered, in your vault but not on the page, and real gaps.
- **Follow-up drafts.** Open applications with no news for 10 days show up under "Gone quiet" (Agenda and Today) with a short, ready-to-send note to your contact. Drafts open in your own email app (CareerLine never sends email); "Mark as sent" records them; at most two per application. With AI, the note may use only claims from the materials linked to that application, and numbers that aren't in them are flagged.
- **Today page.** The home page now shows setup steps that are actually left, your best new matches, applications to follow up on, what's due this week, and sources that are failing.
- **Picture guide** (Guide in the sidebar): a nine-step walkthrough with screenshots of the demo account. Regenerate the screenshots with `npm run guide:screenshots`.
- The add-source screen groups sources by kind, explains where to find each board name or key, and prefills sensible defaults.

### Fixed
- PDF exports drew bullets with a character that text extraction (and so applicant tracking systems) reads as a control character. Bullets are now an en dash, which comes through as text.
- Resume bullets and rule-written cover letters showed achievement metrics as "[metric: 12 hours]". The metric is now worked in naturally, for example "(12 hours saved each month)".

### Upgrading
- One database migration (0011, allows the new source kinds). It runs automatically.

## [1.2.0] - 2026-11-06

### Added
- **Full-access API keys.** A new "Full access" permission lets your AI agent run your job search for you, with no confirmations: facts and stories it adds are saved verified, reminders, stage moves, notes, saving and tracking jobs, and profile edits apply at once, and two new MCP tools, `api_reference` and `api_request`, reach the whole REST API (edit and delete anything, job sources, filters, resumes and cover letters, interview prep, AI and notification settings, backups). Full-access keys also work directly on `/api/v1/...` with `Authorization: Bearer`. Sign-in security (password, two-factor, sessions, single sign-on), API key management, and full data export/import stay out of reach of every key.
- **Change access** on an existing key (Settings → API access), after your password. The key stays the same, so connected apps keep working.
- REST changes made with a key are audited as `api.request` with the key's id.

### Changed
- `compose.override.yaml` is ignored by git (from 1.1.2) and the API access guide now covers Claude Desktop through `mcp-remote` and reverse proxies that require client certificates.

### Upgrading
- One database migration (0010, adds the new permission). It runs automatically.

## [1.1.2] - 2026-11-05

### Fixed
- Creating an API key did nothing once CareerLine asked for your password again: the password box was a form inside the key form, so pressing Enter or Confirm reloaded the page instead of checking the password. It's now a separate form, and the key is created after you confirm.

## [1.1.1] - 2026-11-05

### Fixed
- Running without Docker on Linux and macOS (`./start.sh`, and the end-to-end tests) failed with "Connect call failed ('127.0.0.1', 5432)": the embedded PostgreSQL listens only on a Unix socket there, but the runner always connected over TCP. It now uses the address the server reports (the socket on Linux and macOS, TCP on Windows).
- Alembic loads every table module through the model registry, so autogenerated migrations see the API keys table.

## [1.1.0] - 2026-11-05 — CareerLine: AI agents over MCP, first public release

### Changed
- **Renamed from Waypoint to CareerLine** (the old name collided with HashiCorp Waypoint). Everything that carried the name changed with it: the Python package (`careerline`), settings (`CAREERLINE_*` instead of `WAYPOINT_*`), cookies (`cl_session`, `cl_csrf`, `cl_oidc`), backup files (`careerline-*.clbackup`, new file signature and key-derivation label), export file names, the Docker image and Compose project, and the two-factor issuer shown in authenticator apps. No release had shipped under the old name; backups and `.env` files made before the rename need their `WAYPOINT_` settings renamed and can't be restored by this version.

### Security
- The outbound-request guard now judges NAT64 addresses (`64:ff9b::/96`) by the IPv4 address they embed and refuses deprecated IPv4-compatible addresses (`::/96`), so a host resolving to, for example, `64:ff9b::a9fe:a9fe` can't reach `169.254.169.254` through a NAT64 gateway.

### Added
- **API access for AI agents.** Settings → API access creates personal API keys (shown once, stored hashed, scoped to read / add drafts / propose changes, with an expiry; creating one needs the password). Agents connect over MCP at `POST /api/mcp` (Claude Code, Claude Desktop, ChatGPT, and other MCP clients) and get 21 tools: read the vault, jobs, tracker, and agenda; add vault facts and STAR stories as unverified drafts marked "From API"; add jobs by link or text; and propose reminders, stage moves, notes, saving or tracking jobs, and profile changes, which wait for Confirm on the Assistant page. Keys can't reach the account, security settings, export, deletion, or anything outside the server. Rate-limited and audited (`api_token.created`, `api_token.revoked`, `api.tool`). See `docs/api-access.md`.
- The assistant can propose profile changes (name, headline, location, summary) with `update_profile`.
- GitHub Actions CI: backend lint, types, tests (against Postgres 16), and pip-audit; frontend lint, types, tests, build, license check, and runtime npm audit; Playwright end-to-end tests; and a Docker image build.
- `CAREERLINE_TRUSTED_PROXIES` (Docker Compose): the reverse proxies (IPs or CIDR ranges, such as Traefik's Docker network `172.18.0.0/16`) whose `X-Forwarded-For` / `X-Forwarded-Proto` headers are believed, so rate limits, the audit log, and the session list see real visitor IPs behind a proxy. The image no longer hard-codes `--forwarded-allow-ips 127.0.0.1`; it sets uvicorn's `FORWARDED_ALLOW_IPS=127.0.0.1` as the default instead.
- `CAREERLINE_BIND` (Docker Compose): the host address the app's port is published on. Defaults to `127.0.0.1`; set a LAN address to reach CareerLine from other devices without a reverse proxy.

### Fixed
- Confirming an assistant proposal locks it first, so two confirms at once (two tabs, a retry) apply it only once.

## [1.0.0] - 2026-11-04 — Phases 4–8: Discovery, AI, Materials, Assistant, Polish

### Added — Phase 4: Discovery
- Job sources: Greenhouse, Lever, and Ashby boards; Adzuna; USAJOBS; JSearch; RSS and Atom feeds. Each shows its terms of use. Keys are encrypted per source.
- A background worker (`python -m careerline.worker`, started by the local runner and Compose) with a Postgres job queue: scheduled fetches, retries with backoff, de-duplicated jobs, and daily maintenance.
- Normalization of pay (hourly and yearly), work mode, shifts, clearance, and dates; cross-source de-duplication by fingerprint, with every sighting kept.
- Filters: places and radius, work mode, minimum and target pay, shifts, clearance, required and excluded words, preferred and blocked companies. Matches / Filtered / Saved / Dismissed views with the reason for each.
- Add one job by link (robots.txt respected, LinkedIn, Indeed, and similar sites never fetched) or by pasting its text. Track a posting straight into the tracker.
- `SafeFetcher`: one outbound client that blocks private addresses, pins DNS, re-checks redirects, and caps response size. `CAREERLINE_OUTBOUND_ALLOW_PRIVATE`.

### Added — Phase 5: AI
- Providers: Claude (official SDK), any OpenAI-compatible API, and Ollama, configured per user in Settings → AI, with a connection test.
- Fit scores (0–100) with matched requirements, gaps, and red flags. Keyword scoring needs no AI; AI scoring runs on new matching postings and on demand. Scores go stale and are redone when the vault changes.
- Prompt-injection defenses: untrusted data blocks, standing rules, schema-validated output, and injection-looking text flagged as a red flag.
- PII redaction for hosted providers (on by default), per-call token and cost logging, a monthly budget, and a rate limit.

### Added — Phase 6: Materials
- Tailored resumes and cover letters per posting or application, by rules or AI, built only from usable vault facts.
- A fact check on every line: cited facts must exist and be verified, numbers must appear in them, and unsupported lines are flagged until edited, approved, or removed. Export is blocked while anything is flagged.
- Comparison with the master resume, PDF and Word export, and attaching the file to an application's timeline.

### Added — Phase 7: Assistant and interview prep
- An assistant that answers questions about your search with read tools and proposes changes (reminders, stage moves, notes, saving or tracking jobs) that run only after you confirm. It never sends anything outside the server.
- Interview prep: likely questions per job, matched to your STAR stories, with notes; AI-tailored questions; practice interviews with feedback and a rating per answer.

### Added — Phase 8: Polish
- Insights: response rate by source, stage funnel with conversion, time to first response, applications per week, and quiet applications, with table views.
- Notifications: a daily digest and new-match alerts by email (instance SMTP), ntfy, or Discord/Slack/JSON webhooks; encrypted addresses; test sends; a delivery log.
- Full export (JSON + files) and import into an empty account; password re-confirmation (`/auth/reauth`) for both.
- Scheduled encrypted backups of the whole database with retention, "Back up now" for the owner, and `--verify-backup` / `--restore` options on the start scripts (`python -m careerline.data` underneath).
- Single sign-on with OpenID Connect (Authelia, Authentik, Keycloak, …): PKCE, state, nonce, JWKS-verified ID tokens, account linking, optional auto-create and link-by-verified-email, and an SSO-only mode (`CAREERLINE_PASSWORD_LOGIN=false`). SSO-only accounts can set a password later.
- Demo mode (`start.ps1 -Demo`): a fictional job seeker in a separate database, with registration closed and no outbound requests.
- Encryption key rotation: `start.ps1 -RotateKey` adds a new key and re-encrypts every encrypted value with it; `-KeyStatus` shows which keys are still in use (`python -m careerline.data rekey` / `keys` underneath). Old keys can then be retired.
- Docs: user guide, operations guide (backups, restore, single sign-on with Authelia, notifications, demo, upgrades), and an MkDocs site config.
- Settings: `CAREERLINE_PUBLIC_URL`, `CAREERLINE_SMTP_*`, `CAREERLINE_IMPORT_ARCHIVE_MAX_BYTES`, `CAREERLINE_BACKUP_*`, `CAREERLINE_OIDC_*`, `CAREERLINE_PASSWORD_LOGIN`, `CAREERLINE_DEMO_MODE`.
- Audit events: `discovery.source_created`, `discovery.source_deleted`, `ai.settings_updated`, `document.generated`, `document.exported`, `assistant.action_confirmed`, `auth.reauth`, `auth.reauth_failed`, `auth.sso_linked`, `auth.sso_unlinked`, `auth.sso_failed`, `data.exported`, `data.imported`, `data.backup_requested`, `notifications.updated`, `security.rekey`. Sign-ins through single sign-on are `auth.login` / `auth.register` with `method: oidc`.
- Tests: 318 backend, 66 frontend unit, 5 Playwright end-to-end (one covering add job → score → interview prep → resume → track → insights → export → notifications).

### Changed
- `users.password_hash` may be empty (single-sign-on-only accounts); sessions record how they were created and when the user last re-authenticated.
- The first account can be created through single sign-on.
- Compose mounts the backups volume read-only into the app so the owner can see backups.
- Every encryption context now comes from one module (`careerline/security/contexts.py`); the stored values are unchanged.

### Security
- Every imported archive is validated like API input (types, vault schemas, http(s)-only links), gets fresh IDs, never carries pending assistant actions, and is size-limited before parsing.
- External links in the UI are rendered only for http(s) addresses.
- Sign-in endpoints for single sign-on are rate-limited per IP; ntfy tokens are limited to printable ASCII.
- Dependency scan at release: pip-audit (PyPI and OSV) found no known vulnerabilities in the locked Python packages; npm audit flagged only development-time lint tooling.

## [0.3.0] - 2026-11-04 — Phase 3: Tracker

### Added
- Applications with their own job details (title, company, location, work mode, pay range, currency, link, source, pasted description), priority, applied date, and apply-by deadline.
- Board view: five open stages plus a collapsed Closed column, native drag and drop, and a "Move to…" menu on every card for keyboard and touch. Sortable, filterable list view that stacks on phones.
- Timeline per application. Stage changes are recorded automatically and can't be edited. Notes, "sent" entries (which resume version), interviews, and calls or messages can be added, with file attachments.
- Attachments: PDF, DOCX, PNG, JPEG, and UTF-8 text, checked by content. Stored AES-GCM encrypted in Postgres and served download-only with a sandboxing CSP. 10 MB per file and 250 MB per user by default.
- Contacts shared across applications, with encrypted email and phone, linked to applications by role. Referrals with status and follow-up dates.
- Reminders, plus an agenda that merges reminders, apply-by dates, offer deadlines, and referral follow-ups. A follow-up reminder is offered (never created automatically) when a card moves to Applied.
- Offer comparison: yearly and hourly equivalents, bonus, equity, PTO, schedule, commute, and growth path. The best value in each row is highlighted, and offers are compared only within one currency.
- Overview: "Due soon" and "Pipeline" cards. Sidebar count of items due today or overdue.
- Audit events: `tracker.application_deleted`, `tracker.attachment_uploaded`, `tracker.attachment_deleted`, `tracker.contact_deleted`.
- Settings: `CAREERLINE_ATTACHMENT_MAX_BYTES` and `CAREERLINE_ATTACHMENT_QUOTA_BYTES`.
- Tests: 150 backend, 45 frontend unit, 4 Playwright end-to-end.

### Changed
- API responses' Content-Security-Policy now includes `sandbox`.
- Request-size overrides match route patterns, not only exact paths.
- `FieldCipher` gained `encrypt_bytes` / `decrypt_bytes` for files.

## [0.2.0] - 2026-11-04 — Phase 2: Career Vault

### Added
- Career Vault profile with encrypted email, phone, and address.
- Vault entries for roles, responsibilities, achievements (with optional metrics), projects, certifications (earned / in progress / expired), education, skills, and links. Each kind has a strict schema, and each entry has a verified flag and an evidence note.
- Verification flow: facts you type start verified, imported facts start as drafts, and bulk approve is available. An entry is *usable* by the AI only when it and every parent are verified. The sidebar and Overview show how many drafts need review.
- Resume import from PDF or DOCX into draft entries. The type is checked by content, DOCX files are screened for zip bombs, and parsing runs in a separate process with a timeout and no secrets. A rule-based parser reads sections, dates, and bullets. The original file is never stored, and the extracted text is encrypted. A review screen shows the source text next to the drafts, with edit, change kind, approve, discard, and profile suggestions.
- STAR story bank with tags, linked to vault entries.
- Cross-user isolation enforced by composite foreign keys in the database, as well as in queries.
- Audit events: `vault.import`, `vault.import_deleted`, `vault.verify`, `vault.profile_updated`.
- Per-route request size limit: `CAREERLINE_IMPORT_MAX_BYTES` (5 MB) for uploads, 1 MB elsewhere.
- Tests: 117 backend (unit + API, including isolation on every vault route and hostile-file cases), 28 frontend unit, and 3 Playwright end-to-end.

### Changed
- The local runner now lets real environment variables override `.env`.
- The local runner waits for PostgreSQL crash recovery after an unclean shutdown instead of failing to start.
- `start.ps1` checks exit codes instead of treating progress text on stderr as an error, so it also works with its output redirected to a file.

### Dependencies
- Added `python-docx` (MIT, with `lxml`, BSD-3-Clause) and `pypdf` (BSD-3-Clause).

## [0.1.0] - 2026-11-04 — Phase 1: Foundation

### Added
- FastAPI backend with async SQLAlchemy 2, Alembic migrations, and PostgreSQL 16.
- Local accounts: first-run owner setup, optional open registration, argon2id password hashing with automatic rehash.
- TOTP two-factor authentication: QR enrollment, ±30 s window, replay protection, 10 one-time recovery codes, disable/regenerate with password + code.
- Server-side sessions with opaque tokens (SHA-256 at rest), idle and absolute expiry, session list and revoke, revoke-others on password change and MFA enable.
- CSRF protection (double-submit token bound to the session), strict CSP and security headers, request-size limit, Postgres-backed rate limiting.
- AES-256-GCM field encryption with key versioning and per-field context binding.
- Audit log for registration, sign-in (success/failure), MFA changes, password changes, and session revokes.
- React + TypeScript UI: sign-in, MFA challenge, first-run setup, app shell with navigation, Security settings, light/dark/system themes, responsive layout.
- One-command local runner with embedded PostgreSQL (no Docker needed), plus Dockerfile and Docker Compose.
- Tests: 43 backend (unit + API against real Postgres), 8 frontend unit, 2 Playwright end-to-end.
- License allow-list check for npm dependencies.
