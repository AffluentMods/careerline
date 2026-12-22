// SPDX-License-Identifier: Apache-2.0
import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { PageHead, SectionMenu } from "../components/PageHead";

/**
 * A picture walkthrough. Screenshots are of the demo account (fictional data) and are
 * regenerated with `npm run guide:screenshots`.
 */
type Step = {
  id: string;
  title: string;
  image: string;
  alt: string;
  to: string;
  action: string;
  points: string[];
};

const STEPS: Step[] = [
  {
    id: "vault",
    title: "Put your experience in the vault",
    image: "/guide/vault.jpg",
    alt: "The Career Vault with roles, achievements, and skills, some verified and some drafts.",
    to: "/vault",
    action: "Open the vault",
    points: [
      "Fastest: Import a resume (PDF or Word). Every line becomes a draft.",
      "Verify the drafts that are true. Only verified facts are used for fit scores and resumes, so nothing gets made up.",
      "Add numbers to achievements (\"cut costs 20%\"): they make the biggest difference to resumes.",
    ],
  },
  {
    id: "sources",
    title: "Tell CareerLine where to look",
    image: "/guide/sources.jpg",
    alt: "The source picker, grouped into alert emails, search engines, remote boards, and companies.",
    to: "/jobs/sources",
    action: "Add sources",
    points: [
      "Pick a few kinds: alert emails for LinkedIn and Indeed, a remote board or two, and companies you'd love to work for.",
      "Company boards and remote boards need no account or key.",
      "Each source checks for new jobs on its own schedule, in the background.",
    ],
  },
  {
    id: "alerts",
    title: "Get LinkedIn and Indeed by email",
    image: "/guide/email-alerts.jpg",
    alt: "The job alert emails source form, with mail server, folder, sites, and app password fields.",
    to: "/jobs/sources",
    action: "Set up alert emails",
    points: [
      "On LinkedIn (and Indeed, Glassdoor, ZipRecruiter), save a search and turn on daily email alerts.",
      "Create an app password for your email (Gmail: myaccount.google.com/apppasswords). Not your normal password.",
      "Add the \"Job alert emails\" source with it. CareerLine opens your mailbox read-only and only reads the alert emails.",
      "Tip: a Gmail filter that labels alerts \"Job alerts\", then use that as the folder.",
    ],
  },
  {
    id: "jobs",
    title: "Go through your matches",
    image: "/guide/jobs.jpg",
    alt: "The Jobs list with fit scores, pay, and work mode for each posting.",
    to: "/jobs",
    action: "Open my matches",
    points: [
      "Best fits are at the top. The number is how well your verified facts cover the job's requirements.",
      "Set pay, places and words to avoid in Search setup, so you only see what you'd take.",
      `"Save for later" keeps the good ones, Dismiss hides the rest. Duplicates from different sources are merged.`,
    ],
  },
  {
    id: "posting",
    title: "Check the fit before you apply",
    image: "/guide/posting.jpg",
    alt: "A job posting with matched requirements, gaps, and red flags.",
    to: "/jobs",
    action: "Open a job",
    points: [
      "See which requirements you meet (with the facts that prove it) and which are gaps.",
      "Red flags like unpaid trials or fees are called out.",
      `Choose "I'm applying" to put it in your tracker, then write a resume for it.`,
    ],
  },
  {
    id: "document",
    title: "Send a tailored resume",
    image: "/guide/document.jpg",
    alt: "A tailored resume with each line linked to facts, the screening software check, and the second-opinion review.",
    to: "/materials",
    action: "Open materials",
    points: [
      "Every line is backed by a verified fact. Anything that isn't is marked, and you can't download until you check it.",
      "Add, hide, move or reword lines for this one job. Your vault stays as it is.",
      "With AI on, a second pass reviews it like a recruiter and tightens weak lines (only with things your facts support).",
      "Run the screening software check: it reads the file the way screening software does and shows which of the job's keywords you cover.",
    ],
  },
  {
    id: "tracker",
    title: "Track every application",
    image: "/guide/tracker.jpg",
    alt: "The tracker board with columns from Saved to Offer.",
    to: "/tracker",
    action: "Open the tracker",
    points: [
      "Drag cards from Saved to Applied, Interviewing, and Offer, or use the menu on a card. Each keeps its timeline, files, and contacts.",
      "When you move a job to Applied, keep a copy of the resume you sent, so you know what they read before an interview.",
    ],
  },
  {
    id: "followups",
    title: "Follow up when it goes quiet",
    image: "/guide/followups.jpg",
    alt: "The agenda with applications that have gone quiet and a follow-up draft.",
    to: "/tracker/agenda",
    action: "See follow-ups",
    points: [
      "After 10 days without news, the application shows up here with a ready-to-send note.",
      `It opens in your own email app; CareerLine never sends anything. Choose "I sent it" when you have.`,
      "At most two follow-ups per application. After that, silence is an answer.",
    ],
  },
  {
    id: "interview",
    title: "Prepare for the interview",
    image: "/guide/interview.jpg",
    alt: "Interview prep with likely questions matched to your own stories.",
    to: "/interview",
    action: "Prepare",
    points: [
      "Likely questions for that job, each matched to one of your stories.",
      "No story for a question yet? Write one right there.",
      "With AI on, do a practice interview and get feedback on each answer.",
    ],
  },
];

function Shot({ step }: { step: Step }) {
  const [missing, setMissing] = useState(false);
  if (missing) return null;
  return (
    <a href={step.image} target="_blank" rel="noreferrer" className="guide-shot">
      <img src={step.image} alt={step.alt} onError={() => setMissing(true)} />
    </a>
  );
}

export function GuidePage() {
  const { hash } = useLocation();
  const at = Math.max(
    0,
    STEPS.findIndex((s) => `#${s.id}` === hash),
  );
  const step = STEPS[at]!;
  const next = STEPS[at + 1];
  return (
    <div className="page">
      <div className="tabbed">
        <PageHead inBar title="Guide" sub="From an empty account to interviews, in nine steps." />
        <SectionMenu
          label="Steps"
          value={`/guide#${step.id}`}
          tabs={STEPS.map((s, i) => ({ to: `/guide#${s.id}`, label: `${i + 1}. ${s.title}` }))}
        />
      </div>
      <div className="guide">
        <nav className="idx" aria-label="Steps">
          {STEPS.map((s, i) => (
            <Link key={s.id} to={`#${s.id}`} aria-current={i === at ? "step" : undefined}>
              <span className="num">{i + 1}</span>
              <span className="grow">{s.title}</span>
            </Link>
          ))}
        </nav>
        <article id={step.id}>
          <h2>{step.title}</h2>
          <ul className="bullets">
            {step.points.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <div className="row">
            <Link to={step.to} className="btn btn-primary">
              {step.action}
            </Link>
            {next ? (
              <Link to={`#${next.id}`} className="btn btn-ghost">
                Next: {next.title.charAt(0).toLowerCase() + next.title.slice(1)}
              </Link>
            ) : null}
          </div>
          <Shot key={step.id} step={step} />
          <p className="muted small">The picture shows the demo account, so the data is made up.</p>
        </article>
      </div>
    </div>
  );
}
