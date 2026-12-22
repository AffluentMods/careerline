# User guide

A tour of CareerLine in the order you'd normally use it. Everything here works without an AI provider except where it says **(AI)**. Inside the app, **Guide** in the sidebar has the same walkthrough with pictures, one step at a time. **Today** (the home page) puts the one thing to do first at the top, then what's due this week, your pipeline, your best new matches, and any setup you haven't finished.

## 1. Build your Career Vault

Open **Career Vault**. It's one page: the list on the left jumps to each section. Add your roles, then the responsibilities and achievements under each one, plus projects, certifications, education, skills, and links. Add a metric to an achievement when you have one ("18% fewer late deliveries").

Only **verified** facts are ever used to score jobs or write materials. Facts you type are verified when you save them; imported facts start as drafts. A fact under a draft role isn't usable until the role is verified too. The sidebar shows how many drafts are waiting, and the vault asks about each one in a plain sentence: **Yes, verify**, **Edit**, or **Delete**.

**Import a resume** (PDF or Word, up to 5 MB, drop it on the page or choose it) to get started faster. CareerLine creates drafts only; review them next to the extracted text and approve what's right.

**Stories:** write STAR stories (situation, task, action, result) and link each to the facts it's based on. Interview prep matches questions to these.

## 2. Find jobs

Open **Jobs**, then **Search setup**. It has three tabs: **Sources**, **Filters**, and **Employer scoring**. On **Sources**, choose **Add a source**; the list is grouped and searchable, and shows how to set each one up:

| Source | What you need |
|---|---|
| **Job alert emails** (LinkedIn, Indeed, Glassdoor, ZipRecruiter, Monster, GovernmentJobs/NEOGOV, Workday career sites, Microsoft Careers, USAJOBS) | Email alerts turned on at those sites, and an app password for the mailbox they arrive in (see below). |
| Adzuna | A free app ID and key from developer.adzuna.com. |
| USAJOBS | A free API key and the email you registered with. |
| JSearch (Google for Jobs: LinkedIn, Indeed, Glassdoor, company sites) | A RapidAPI key; the free plan works. |
| Arbeitnow (Germany and Europe) | Nothing. Keywords and a city to filter by. |
| RSS or Atom feed | The feed address. |
| Remotive, Remote OK, Himalayas, Jobicy (remote jobs) | Nothing. Your keywords. These boards ask to be checked at most a few times a day, so the shortest interval is 6 hours. |
| **Workday career site** (Boeing, MultiCare, Nordstrom... one employer each) | The career site's address, like `https://multicare.wd1.myworkdayjobs.com/multicare`, and title keywords. CareerLine reads only the sitemap the site publishes and the job details on matching job pages, where robots.txt allows: at most 25 new pages per run, every 12 hours at most, and never a job it already has. A Workday sitemap lists only the employer's 100 newest jobs, so this source catches new postings as they appear; older openings come through alert emails. Workday's own website terms discourage automated reading, so alert emails (above) remain the safest way to follow Workday employers; this source is there if you choose it. |
| Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Recruitee, Personio (one company each) | The company's board name, from its careers page address. No key. |
| Hacker News "Who is hiring?" | Your keywords. Reads this month's thread of jobs posted by founders and hiring managers. |

CareerLine fetches each source on the schedule you set (every 12 hours by default), merges the same job seen on several sources, and never scrapes sites that forbid it: it doesn't fetch LinkedIn, Indeed, Glassdoor, ZipRecruiter, Monster, SimplyHired, Dice, or CareerBuilder pages.

**Getting LinkedIn and Indeed jobs through alert emails.** Those sites don't allow scraping, but they'll email you new jobs for a saved search. CareerLine reads those emails:

1. On LinkedIn (Jobs → search → **Set alert**, daily, by email), and on Indeed, Glassdoor, ZipRecruiter, or Monster, save searches and turn on email alerts.
2. Optional but tidy: a mail filter that labels them (for example "Job alerts"), so CareerLine only has to look in that folder. A separate mailbox just for alerts is the most private option.
3. Create an **app password** for that mailbox (Gmail: myaccount.google.com/apppasswords, which needs 2-step verification; Outlook: account.microsoft.com/security). Don't use your normal password.
4. Add the **Job alert emails** source with the mail server (filled in for Gmail), folder, and app password, and pick which sites' alerts to read.

**Government and Workday employers.** City, county, and state employers that post on GovernmentJobs.com (NEOGOV) don't allow automated fetching either, so use their alerts too: sign in at governmentjobs.com and set up a job alert, or a Job Interest Card for each agency. For employers whose careers site is on Workday (`<company>.wd1.myworkdayjobs.com`), create a candidate account there and turn on job alerts. Microsoft Careers and USAJOBS saved searches work the same way. From these alerts CareerLine also reads the pay (monthly and biweekly pay is turned into a yearly figure), the job type, and the closing date when they're listed.

Alert emails in a layout CareerLine doesn't recognize are skipped and counted, and the count shows under the source (for example, "Skipped 2 alert emails..."). If that keeps happening for a site, open an issue with an anonymized copy of the email.

The mailbox is opened read-only over TLS: nothing is marked read, moved, or deleted, and only messages from those sites' alert senders from the last week are read. Each job's link is cleaned of tracking codes. Alert emails only carry a title, company, and location, so paste the full description into a job (or open it from another source) for a better fit score.

**Filters** (Jobs, Search setup, Filters) decide what's a match: cities, how far from home (enter your ZIP code and miles; the ZIP is looked up in a list that comes with CareerLine, not sent to another service), remote/hybrid/on-site, minimum and target pay (hourly; yearly pay is divided by 2,080), shifts, clearance, words to require or exclude, and companies to prefer or hide. Postings that fail a filter go to **Filtered out** with the reason; nothing is deleted.

**Add a job** you found elsewhere: paste a link (read once, if the site allows it) or paste the text.

**Is it still open?** CareerLine re-checks the jobs you care about: saved and tracked jobs once a day, and new jobs that score at or above your match threshold (Settings → Notifications) every three days. A job is marked closed when its page is gone, redirects to a general careers page, or says so ("no longer accepting applications" and similar). A job that a company takes off its own board closes too, and a job past its closing date leaves your matches. Closed jobs move to the **Closed** tab in Jobs with the reason; one that comes back is reopened. When a job is reopened, or its pay or closing date changes, the job and the next digest say so. Nothing is deleted: if the job is in your tracker, its application gets a note so you can decide what to do. Sites whose robots.txt forbids automated visits (LinkedIn, Indeed, GovernmentJobs...) are never fetched; those jobs show "Not checked" and when a source or alert email last listed them. The closed-page phrases live in `backend/careerline/discovery/closed_markers.json`, so new ones can be added without code changes.

## 3. Score and decide

Each posting gets a **fit score** from 0 to 100, labeled Strong (80 and up), Possible (60 to 79), or Weak, with what matches, the gaps, and red flags such as "pay a fee to start" or text that tries to give instructions to an AI.

- **By keywords** works offline and is always available.
- **(AI)** With a provider set up in Settings → AI (Claude, an OpenAI-compatible API, or a local Ollama), new matches are scored by the model. The model sees only your verified facts and the posting, which is marked as untrusted data. Settings → AI shows each call's tokens and estimated cost and enforces your monthly budget. An option (on by default) removes email addresses, phone numbers, and street addresses before text goes to a hosted provider.

A score marked **limited** rests on very little text; paste the full description for a better one. New jobs are scored by AI at most 50 per run and about 200 a day, newest first.

Scores are redone automatically when your vault changes.

The score you see is the fit score plus a few points for what you've said matters (Jobs, Search setup, **Employer scoring**), and each job's page shows how it adds up:

- **Employer type**: public (city, county, state, federal, schools, transit, ports; +10 by default), regulated (hospitals, utilities, banks and credit unions, aerospace; +6), big tech (+2), private (0), and staffing agencies, shown as "Contract via agency" (−10). The type comes from your own employer list first, then a built-in list (`employers.json`), then words in the company name ("County", "Credit Union", "Staffing"), then the posting text ("on behalf of our client"). Your list starts from your preferred companies; add, change, or remove entries, and use **Check a company** to see why a name gets its type.
- **Job details** found in the posting: contract or temporary (−5), a stretch when it asks for 5 or more years (−3), "or equivalent experience" (+3), and an eligible list (government hiring from a ranked list; 0, shown as a label).

Change any weight from −30 to +30. Saving re-applies them to every job at once, with no rescoring.

## 4. Tailor materials

**Get ready to apply** on a posting, and **For this job** on a tracked application, list the resume, cover letter, and interview prep with the state of each. Choose **Write** to start one, or **(AI)** the "with AI" version from its menu. Every line cites the vault facts it came from; click a line in the preview to see them, edit it, or remove it. A line is **flagged** when it cites no verified fact, or contains a number that isn't in the facts it cites. A line whose fact you changed since is marked too. Edit it, approve it as true, or remove it: export stays locked until nothing is flagged.

**(AI) Second opinion.** Documents written with AI get a second, independent pass that reads the draft like a recruiter skimming it: vague lines, filler, and missing keywords. It rewrites only the lines that clearly get better, and a rewrite is applied only if it passes the same fact check (a rewrite that adds a number your facts don't have is thrown away and listed as rejected). It also lists what the job asks for that your facts support but the draft doesn't show, and the real gaps that it won't fake. Use **Get** beside **Second opinion** on any document written for a job, and **Again** to repeat it.

**Screening software check.** Screening software doesn't look at the page; it pulls the text out of the file. **Run** does the same with the PDF (or the Word file) and shows: whether your name and every contact detail come through as text, garbled characters, whether the sections read in order, page count, and **keyword match**: which of the posting's skills and terms the file covers, which are in your vault but not on this page (worth adding), and which aren't in your facts at all (gaps; don't add them unless they're true). **What the software reads** shows the extracted text.

**Edit the resume.** Add a line from your vault or in your own words, move it up or down, or hide it and bring it back later. Hidden lines are never exported. You can rename a document, and versions written for the same job are numbered.

PDFs show Latin, Greek, and Cyrillic letters. For Chinese, Japanese, Korean, Hebrew, or Arabic text, use the Word file.

**Compare with master** shows a tailored resume next to your master resume. **Download PDF** is at the top; the menu beside it has the Word file and saves either one to the application's timeline.

## 5. Track applications

**I'm applying** creates an application with a copy of the posting. Move it through Saved → Applied → Screening → Interviewing → Offer (and Accepted, Rejected, or Withdrawn). Drag the card on the board, or use its menu. Each stage change is recorded on the timeline; add notes, what you sent, interviews, and calls, with files. Contacts, referrals, reminders, and the Agenda tab keep follow-ups from slipping. **Offers** compares offers side by side.

**What you sent.** When you move an application to Applied, you can save the exact resume and cover letter as PDF copies on it. They don't change if you edit the document later.

**Calendar.** The Agenda tab has a calendar file (.ics) with your interviews, reminders, and deadlines for any calendar app. It's a download, not a live link, so get a new one when things change.

**Follow-ups.** An open application (Applied, Screening, or Interviewing) with no news for 10 days shows up under **Gone quiet** on the Agenda tab and on Today. **Follow up** drafts a short, polite note: greeting your recruiter or hiring-manager contact by name if you've added one, mentioning the role and when you applied, asking about the timeline. **(AI)** "Write it with AI" can work in one relevant point, but only from the resume and cover letter linked to that application (what the employer already has); a number that isn't in them is flagged. CareerLine never sends email: **Open in email** opens the draft in your own email app, and **I sent it** records it on the timeline. It suggests at most two follow-ups per application.

## 6. Prepare for interviews

On a posting or application, **Prepare questions** lists likely behavioral, technical, situational, and company questions, each matched to your stories, with space for notes. **(AI)** "Prepare with AI" tailors the questions to the posting, and **Practice interview** runs a mock interview: one question at a time, feedback on each answer (strengths, what to improve, a rating from 1 to 5).

## 7. Ask the assistant (AI)

**Assistant** answers questions about your search using your data: "What should I follow up on this week?", "Which saved jobs fit me best?" It can look things up on its own. Anything that would change your data (add a reminder, move an application, add a note, save or track a job) is asked first in plain words, with a button that says what it does (like **Add reminder**) and **No thanks**; nothing changes until you say yes. It never sends email or messages.

**Use your own AI agent instead (or as well).** In **Settings → API access**, create a key and connect Claude, ChatGPT, or another MCP client. Ask it to fill in your vault from your resume, add jobs, or plan your follow-ups. Facts it adds show up in the Career Vault as drafts marked **From API** for you to verify, and its proposed changes wait on the Assistant page. This works without setting up an AI provider in CareerLine. See [API access](api-access.md).

## 8. See what's working

**Insights** shows, for all time or the last 30/90/365 days:

- how many applications you sent and what share got an answer (any reply, including a rejection),
- the funnel from Applied to Accepted and the share that moved on at each step,
- response rate and typical response time by source (where you found the job),
- applications per week and how long employers took to answer,
- applications that have gone quiet for 30 days.

Each chart has a **Show table** button.

## 9. Stay informed

Settings → **Notifications**: a 6am digest (new matches with pay, location, distance and source, jobs closing within a week, jobs that closed, sources with errors, and what's due), alerts for strong new matches, and **closing soon** reminders (3 days and 1 day before a saved or tracked job's closing date, at your digest hour in your time zone), and a heads-up before interviews and reminders that have a time (an hour before, or what you choose), by email (your own Gmail or other account with an app password, or the server's mail server), ntfy push (ntfy.sh or your own server), or a Discord, Slack, or JSON webhook. See [operations](operations.md#notifications) for setting up each channel.

## 10. Keep your data safe

- Settings → **Security**: two-factor authentication, active sessions, password, linked single sign-on accounts, your sign-in email, recent security activity, and deleting your account. Forgot your password? The person who runs the server can [reset it](operations.md).
- Settings → **Data**: download everything as a zip (after confirming your password), import an export into an empty account, and (owner only) see backups and back up now.

See [operations](operations.md) for backups, restores, and moving to another server.
