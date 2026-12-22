// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { AiError } from "../../components/AiError";
import { DraftNotice } from "../../components/FormExtras";
import { MicIcon, PlusIcon } from "../../components/icons";
import { LoadError, Placeholder, StaleNotice } from "../../components/Load";
import { Menu } from "../../components/Menu";
import { PageHead } from "../../components/PageHead";
import { PickJob } from "../../components/PickJob";
import {
  Button,
  ConfirmRow,
  FullPageLoader,
  Notice,
  SelectField,
  SlideDrawer,
  TextAreaField,
} from "../../components/ui";
import { useToast } from "../../components/Toast";
import { useAiSettings } from "../../lib/ai";
import { errorMessage } from "../../lib/api";
import {
  useInterviewMutations,
  useMock,
  useMocks,
  usePrep,
  usePreps,
  type Mock,
  type MockTurn,
  type Prep,
  type Question,
} from "../../lib/assistant";
import { useDraft } from "../../lib/drafts";
import { formatAgo, formatAgoTime, nextStepLine, useApplications, type ApplicationSummary } from "../../lib/tracker";
import { useWide } from "../../lib/useWide";
import { useEntries, useStories, type Story } from "../../lib/vault";
import { groupVersions, jobKey } from "../../lib/versions";
import { StoryFacts, StoryForm } from "../vault/StoriesTab";

// --- pure helpers (unit tested) ----------------------------------------------------------

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function prepFor(app: ApplicationSummary, preps: Prep[]): Prep | undefined {
  return preps.find(
    (p) => p.application_id === app.id || (same(p.target_title, app.title) && same(p.target_company, app.company)),
  );
}

/** The application whose interview comes first: interviewing before screening, then what's due soonest. */
export function nextInterview(apps: ApplicationSummary[]): ApplicationSummary | undefined {
  // A reminder that names the interview comes before a thank-you note for one that already happened.
  const about = (title: string) => /\b(interview|panel|screen|call)\b/i.test(title) && !/\bthank/i.test(title);
  const due = (a: ApplicationSummary) =>
    a.next_due ? `${about(a.next_due.title) ? 0 : 1}${a.next_due.due_on}` : "9";
  return apps
    .filter((a) => a.stage === "interviewing" || a.stage === "screening")
    .sort((a, b) =>
      a.stage === b.stage ? due(a).localeCompare(due(b)) : a.stage === "interviewing" ? -1 : 1,
    )[0];
}

/** Turns grouped as question, answer, and the feedback that came with the next question. */
export function mockRounds(turns: MockTurn[]): { question: string; answer: string; feedback: MockTurn }[] {
  const rounds: { question: string; answer: string; feedback: MockTurn }[] = [];
  let question = "";
  let answer: string | null = null;
  for (const t of turns) {
    if (t.role === "candidate") {
      answer = t.text;
      continue;
    }
    if (answer !== null) rounds.push({ question, answer, feedback: t });
    answer = null;
    question = t.text;
  }
  return rounds;
}

const KIND: Record<Question["category"], string> = {
  behavioral: "A behavioral question",
  technical: "A technical question",
  situational: "A situational question",
  company: "A question about the company",
};

const jobName = (x: { target_title: string; target_company: string }) =>
  [x.target_title, x.target_company].filter(Boolean).join(", ");

// --- all preps ------------------------------------------------------------------------------

export function InterviewHomePage() {
  const preps = usePreps();
  const apps = useApplications();
  const stories = useStories();
  const m = useInterviewMutations();
  const navigate = useNavigate();
  const [reading, setReading] = useState<Story | null>(null);
  const [picking, setPicking] = useState(false);
  const items = preps.data ?? [];
  const groups = groupVersions(items, jobKey);
  const next = preps.data ? nextInterview(apps.data ?? []) : undefined;
  const ready = next ? prepFor(next, items) : undefined;

  async function prepare(applicationId: string) {
    try {
      const prep = await m.createPrep.mutateAsync({ method: "rules", application_id: applicationId });
      navigate(`/interview/${prep.id}`);
    } catch {
      // shown below
    }
  }

  return (
    <div className="page">
      <PageHead
        inBar
        title="Interview prep"
        sub={
          next?.next_due
            ? `Next for ${next.company || next.title}: ${nextStepLine(next.next_due)}.`
            : "Likely questions for your jobs, matched to your own stories."
        }
        actions={
          <Button onClick={() => setPicking(true)}>
            <PlusIcon />
            Prepare for a job
          </Button>
        }
      />
      {m.createPrep.error && !picking ? <AiError error={m.createPrep.error} /> : null}
      <StaleNotice query={[preps, apps, stories]} />
      {next ? (
        <section className="next row-between prep-lead">
          <div>
            <h2>{[next.title, next.company].filter(Boolean).join(", ")}</h2>
            <p>
              {next.stage === "interviewing" ? "You're interviewing here" : "You have a first screen here"}
              {ready ? `, with ${ready.questions.length} questions ready.` : " and have no questions prepared yet."}
            </p>
          </div>
          {ready ? (
            <Link className="btn btn-primary" to={`/interview/${ready.id}`}>
              Open questions
            </Link>
          ) : (
            <Button busy={m.createPrep.isPending} onClick={() => void prepare(next.id)}>
              Prepare questions
            </Button>
          )}
        </section>
      ) : null}

      {preps.isPending ? <FullPageLoader /> : null}
      {preps.isError && !preps.data ? <LoadError error={preps.error} onRetry={preps.refetch} /> : null}
      {preps.data ? (
        <section>
          <h2>Your preps</h2>
          {items.length ? (
            <ul className="rows">
              {groups.map((g) => (
                <PrepGroup key={g.key} latest={g.latest} older={g.older} />
              ))}
            </ul>
          ) : (
            <p className="muted today-none">No questions prepared yet. Choose &quot;Prepare for a job&quot; to start.</p>
          )}
        </section>
      ) : null}

      {stories.data ? (
        <section className="prep-stories">
          <h2>Stories you can tell</h2>
          {stories.data.length ? (
            <ul className="rows">
              {stories.data.map((s) => (
                <li key={s.id}>
                  <span className="grow row-title">{s.title}</span>
                  <Button variant="secondary" size="sm" aria-label={`Read ${s.title}`} onClick={() => setReading(s)}>
                    Read
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty">
              <p>Write one or two first, so questions can be matched to them.</p>
              <Link className="btn btn-secondary" to="/vault/stories?add=1">
                Write a story
              </Link>
            </div>
          )}
        </section>
      ) : null}
      <PickJob
        open={picking}
        title="Prepare for a job"
        about="Pick the job. You get likely questions from its posting, each matched to a story you can tell."
        error={m.createPrep.error ? <AiError error={m.createPrep.error} /> : null}
        onClose={() => setPicking(false)}
        actions={(app) => (
          <Button
            variant="secondary"
            size="sm"
            busy={m.createPrep.isPending && m.createPrep.variables?.application_id === app.id}
            disabled={m.createPrep.isPending}
            aria-label={`Prepare for ${app.title}`}
            onClick={() => void prepare(app.id)}
          >
            Prepare
          </Button>
        )}
      />
      <SlideDrawer open={reading !== null} title={reading?.title ?? ""} onClose={() => setReading(null)}>
        {reading ? (
          <>
            <StoryFacts story={reading} />
            <div>
              <Link to="/vault/stories">Edit your stories</Link>
            </div>
          </>
        ) : null}
      </SlideDrawer>
    </div>
  );
}

function PrepGroup({ latest, older }: { latest: Prep; older: Prep[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <PrepRow prep={latest} mark={older.length > 0}>
        {older.length ? (
          <button type="button" className="link-btn small" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide" : "Show"} {older.length} older version{older.length === 1 ? "" : "s"}
          </button>
        ) : null}
      </PrepRow>
      {open ? older.map((p) => <PrepRow key={p.id} prep={p} old />) : null}
    </>
  );
}

function PrepRow({ prep: p, mark, old, children }: { prep: Prep; mark?: boolean; old?: boolean; children?: ReactNode }) {
  const m = useInterviewMutations();
  const [deleting, setDeleting] = useState(false);
  const matched = p.questions.filter((q) => q.story_ids.length > 0).length;
  const made = `made ${formatAgoTime(p.created_at)}`;
  return (
    <li className={old ? "is-older" : undefined}>
      <div className="grow">
        <div className="row">
          <Link to={`/interview/${p.id}`} className="row-title">
            {p.target_title}
          </Link>
          {mark ? <span className="badge">Latest</span> : null}
        </div>
        <div className="muted small">{[p.target_company, made].filter(Boolean).join(", ")}</div>
        {children}
        {m.deletePrep.error ? <Notice>{errorMessage(m.deletePrep.error)}</Notice> : null}
        {deleting ? (
          <ConfirmRow
            action="Delete"
            busy={m.deletePrep.isPending}
            onConfirm={() => m.deletePrep.mutate(p.id, { onError: () => setDeleting(false) })}
            onCancel={() => setDeleting(false)}
          >
            Delete these questions and your notes on them?
          </ConfirmRow>
        ) : null}
      </div>
      <span className="wide-only">
        {p.questions.length} questions, {matched} matched to a story
      </span>
      <Menu
        label={`More for ${p.target_title}${old ? `, ${made}` : ""}`}
        items={[
          { label: "Open", to: `/interview/${p.id}` },
          { label: "Delete", danger: true, onSelect: () => setDeleting(true) },
        ]}
      />
    </li>
  );
}

// --- one prep ----------------------------------------------------------------------------------

export function PrepPage() {
  const { prepId = "" } = useParams();
  const prep = usePrep(prepId);
  const wide = useWide();
  const [picked, setPicked] = useState<string | null>(null);
  const [practicing, setPracticing] = useState(false);
  if (prep.isPending) return <FullPageLoader />;
  if (!prep.data) {
    return (
      <div className="page">
        <PageHead back={{ to: "/interview", label: "Back to interview prep" }} title="Interview prep" />
        <LoadError error={prep.error} onRetry={prep.refetch} />
      </div>
    );
  }
  const p = prep.data;
  const at = p.questions.findIndex((q) => q.id === picked);
  const shown = at >= 0 ? p.questions[at] : wide ? p.questions[0] : undefined;
  const missing = p.questions.filter((q) => !q.story_ids.length).length;

  return (
    <div className="page">
      <div className="ruled">
        <PageHead
          back={{ to: "/interview", label: "Back to interview prep" }}
          title={jobName(p)}
          sub={`${p.questions.length} likely question${p.questions.length === 1 ? "" : "s"}. ${
            missing ? `${missing} ${missing === 1 ? "has" : "have"} no story yet.` : "Each one has a story."
          }`}
          actions={
            <>
              {p.posting_id ? (
                <Link className="btn btn-ghost" to={`/jobs/postings/${p.posting_id}`}>
                  Open posting
                </Link>
              ) : null}
              {p.application_id ? (
                <Link className="btn btn-ghost" to={`/tracker/applications/${p.application_id}`}>
                  Open application
                </Link>
              ) : null}
              <Button onClick={() => setPracticing(true)}>
                <MicIcon />
                Practice interview
              </Button>
            </>
          }
        />
        <StaleNotice query={prep} />
      </div>
      <div className="split prep-split">
        {wide || !shown ? (
          <ol className="split-side" aria-label="Questions">
            {p.questions.map((q, i) => (
              <li key={q.id}>
                <button
                  type="button"
                  className="question-row"
                  aria-current={shown?.id === q.id ? "true" : undefined}
                  onClick={() => setPicked(q.id)}
                >
                  <span className="muted num">{i + 1}</span>
                  <span className="grow">
                    {q.question}
                    {q.story_ids.length ? null : <span className="due small">No story yet</span>}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        ) : null}
        {shown ? (
          <div className="split-main">
            {wide ? null : (
              <button type="button" className="link-btn back-link" onClick={() => setPicked(null)}>
                All questions
              </button>
            )}
            <QuestionPane key={shown.id} prep={p} q={shown} />
          </div>
        ) : null}
      </div>
      <SlideDrawer
        open={practicing}
        title="Practice interview"
        subtitle="An AI interviewer asks one question at a time and gives feedback on each answer."
        onClose={() => setPracticing(false)}
      >
        <Practice prep={p} />
      </SlideDrawer>
    </div>
  );
}

function QuestionPane({ prep, q }: { prep: Prep; q: Question }) {
  const m = useInterviewMutations();
  const stories = useStories();
  const entries = useEntries();
  const toast = useToast();
  const [writing, setWriting] = useState(false);
  const best = q.story_ids[0];
  const story = stories.data?.find((s) => s.id === best);
  const title = (id: string) => prep.stories[id] ?? stories.data?.find((s) => s.id === id)?.title ?? "Your story";
  const choose = (id: string) =>
    m.patchQuestion.mutate({
      prepId: prep.id,
      questionId: q.id,
      story_ids: [id, ...q.story_ids.filter((x) => x !== id)],
    });
  const others = (stories.data ?? []).filter((s) => s.id !== best);

  return (
    <article className="question">
      <h2>{q.question}</h2>
      <p className="muted">
        {/* Some reasons already name the kind of question. */}
        {q.why.toLowerCase().includes(q.category) ? q.why : `${KIND[q.category]}. ${q.why}`}
      </p>
      {best ? (
        <>
          <div className="row-between">
            <h3>A story that fits: {title(best)}</h3>
            {others.length ? (
              <Menu
                label="Use another story"
                className="btn btn-ghost btn-sm"
                items={others.map((s) => ({ label: s.title, onSelect: () => choose(s.id) }))}
              >
                Use another story
              </Menu>
            ) : null}
          </div>
          {story ? (
            <div className="panel">
              <StoryFacts story={story} />
            </div>
          ) : null}
          {q.story_ids.length > 1 ? (
            <p className="muted question-also">Also fits: {q.story_ids.slice(1).map(title).join(", ")}</p>
          ) : null}
        </>
      ) : (
        <div className="ask row-between">
          <div>
            <strong>No story yet.</strong> Pick one you&apos;ve written, or write one for this question.
          </div>
          <div className="row">
            {others.length ? (
              <Menu
                label="Choose a story"
                className="btn btn-secondary btn-sm"
                items={others.map((s) => ({ label: s.title, onSelect: () => choose(s.id) }))}
              >
                Choose a story
              </Menu>
            ) : null}
            <Button variant="secondary" size="sm" onClick={() => setWriting(true)}>
              Write a story
            </Button>
          </div>
        </div>
      )}
      {m.patchQuestion.error ? <Notice>{errorMessage(m.patchQuestion.error)}</Notice> : null}
      <Notes prep={prep} q={q} />
      <SlideDrawer
        open={writing}
        wide
        title="Write a story"
        subtitle={`For: ${q.question}`}
        onClose={() => setWriting(false)}
      >
        {entries.data ? (
          <StoryForm
            entries={entries.data}
            start={{ key: `question-${q.id}`, title: "", tags: [q.category] }}
            onSaved={(saved) => {
              setWriting(false);
              choose(saved.id);
              toast.push("Story saved and matched to this question.");
            }}
            onCancel={() => setWriting(false)}
          />
        ) : entries.isError ? (
          <LoadError error={entries.error} onRetry={entries.refetch} />
        ) : (
          <Placeholder label="Loading your facts" />
        )}
      </SlideDrawer>
    </article>
  );
}

const NOTES_WAIT_MS = 1500;

/** Saves by itself after a short pause and when the box loses the focus. Says so when it couldn't. */
function Notes({ prep, q }: { prep: Prep; q: Question }) {
  const { mutateAsync, isPending } = useInterviewMutations().patchQuestion;
  const toast = useToast();
  const draft = useDraft(`notes-${prep.id}-${q.id}`, q.notes);
  const [failed, setFailed] = useState<string | null>(null);
  const { value, dirty, done, saving } = draft;

  const save = useCallback(async () => {
    setFailed(null);
    saving();
    try {
      await mutateAsync({ prepId: prep.id, questionId: q.id, notes: value });
      done(value);
    } catch (err) {
      setFailed(errorMessage(err));
      // The question may be off the screen by now.
      toast.push("Your interview notes weren't saved. They're kept in this browser.");
    }
  }, [mutateAsync, prep.id, q.id, value, done, saving, toast]);

  useEffect(() => {
    if (!dirty) return;
    const timer = window.setTimeout(() => void save(), NOTES_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [dirty, save]);

  return (
    <div className="question-notes stack-sm">
      <TextAreaField
        label="Your notes"
        rows={5}
        maxLength={5000}
        value={value}
        placeholder="Key points, numbers, or how you want to open"
        hint={
          <span role="status">
            {isPending ? "Saving" : failed ? "Not saved" : dirty ? "Saves by itself" : value ? "Saved" : ""}
          </span>
        }
        onChange={(e) => draft.set(e.target.value)}
        onBlur={() => {
          if (dirty && !isPending) void save();
        }}
      />
      {failed ? (
        <div className="notice notice-error load-failed" role="alert">
          <span className="grow">Your notes weren&apos;t saved. {failed}</span>
          <Button type="button" variant="secondary" size="sm" onClick={() => void save()}>
            Try again
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Practice({ prep }: { prep: Prep }) {
  const ai = useAiSettings();
  const mocks = useMocks(prep.id);
  const m = useInterviewMutations();
  const navigate = useNavigate();
  const [count, setCount] = useState("5");
  const aiOn = Boolean(ai.data && ai.data.provider !== "none");

  async function start() {
    try {
      const mock = await m.startMock.mutateAsync({ prep_id: prep.id, max_questions: Number(count) });
      navigate(`/interview/mock/${mock.id}`);
    } catch {
      // shown below
    }
  }

  return (
    <>
      {aiOn ? (
        <>
          <SelectField
            label="How many questions"
            value={count}
            options={["3", "5", "8"].map((v) => ({ value: v, label: `${v} questions` }))}
            onChange={(e) => setCount(e.target.value)}
          />
          <div>
            <Button busy={m.startMock.isPending} onClick={() => void start()}>
              Start practice
            </Button>
          </div>
        </>
      ) : ai.isPending ? null : !ai.data ? (
        <LoadError error={ai.error} onRetry={ai.refetch} />
      ) : (
        <div className="empty">
          <p>Practice needs an AI model to ask the questions. You can still use the question list without one.</p>
          <Link className="btn btn-primary" to="/settings/ai">
            Choose a model
          </Link>
        </div>
      )}
      {m.startMock.error ? <AiError error={m.startMock.error} /> : null}
      {mocks.isError && !mocks.data ? <LoadError error={mocks.error} onRetry={mocks.refetch} /> : null}
      {mocks.data?.length ? (
        <section>
          <h3>Earlier practice</h3>
          <ul className="rows">
            {mocks.data.map((mk) => (
              <li key={mk.id}>
                <Link className="grow" to={`/interview/mock/${mk.id}`}>
                  {mk.max_questions} questions, {formatAgo(mk.created_at)}
                </Link>
                <span className="muted">{mk.status === "finished" ? "Finished" : "In progress"}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

// --- practice interview -----------------------------------------------------------------------------

export function MockPage() {
  const { mockId = "" } = useParams();
  const mock = useMock(mockId);
  if (mock.isPending) return <FullPageLoader />;
  if (!mock.data) {
    return (
      <div className="page">
        <PageHead back={{ to: "/interview", label: "Back to interview prep" }} title="Practice interview" />
        <LoadError error={mock.error} onRetry={mock.refetch} />
      </div>
    );
  }
  return <MockView mock={mock.data} />;
}

function MockView({ mock: s }: { mock: Mock }) {
  const rounds = mockRounds(s.turns);
  const last = rounds.at(-1);
  const active = s.status === "active";
  const question = s.turns.filter((t) => t.role === "interviewer").at(-1)?.text ?? "";

  return (
    <div className="page">
      <div className="ruled">
        <PageHead
          back={{
            to: s.prep_id ? `/interview/${s.prep_id}` : "/interview",
            label: active ? "Leave practice" : "Back to your questions",
          }}
          title={active ? `Question ${Math.min(rounds.length + 1, s.max_questions)} of ${s.max_questions}` : "Practice finished"}
          sub={jobName(s)}
        />
      </div>
      <div className={last && active ? "with-side mock-body" : "question"}>
        {active ? (
          <AnswerForm key={rounds.length} mock={s} round={rounds.length} question={question} />
        ) : (
          <div className="stack">
            {question ? <p className="plain-text">{question}</p> : null}
            <p>
              That&apos;s the end of this practice interview. You answered {rounds.length} question
              {rounds.length === 1 ? "" : "s"}.
            </p>
            <Rounds rounds={rounds} />
          </div>
        )}
        {last && active ? (
          <aside className="panel mock-side" aria-label="Your last answer">
            <Feedback title="Your last answer" turn={last.feedback} />
            <details className="mock-earlier">
              <summary>Earlier questions and your answers</summary>
              <div className="details-body">
                <Rounds rounds={rounds} plain />
              </div>
            </details>
          </aside>
        ) : null}
      </div>
    </div>
  );
}

function AnswerForm({ mock, round, question }: { mock: Mock; round: number; question: string }) {
  const m = useInterviewMutations();
  const draft = useDraft(`answer-${mock.id}-${round}`, "");

  async function submit(e: FormEvent) {
    e.preventDefault();
    const text = draft.value.trim();
    if (!text) return;
    try {
      // The next question replaces this form as soon as the answer is in.
      await m.answer.mutateAsync({ id: mock.id, text });
      draft.done();
    } catch {
      // shown below
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      <p className="mock-question">{question}</p>
      <DraftNotice draft={draft} />
      <label htmlFor="answer" className="muted">
        Cover the situation, your task, what you did, and the result.
      </label>
      <textarea
        id="answer"
        aria-label="Your answer"
        rows={12}
        maxLength={6000}
        value={draft.value}
        placeholder="Answer as you would in the interview"
        disabled={m.answer.isPending}
        onChange={(e) => draft.set(e.target.value)}
      />
      {m.answer.error ? <AiError error={m.answer.error} /> : null}
      <div>
        <Button type="submit" busy={m.answer.isPending} disabled={!draft.value.trim()}>
          Submit answer
        </Button>
      </div>
    </form>
  );
}

function Rounds({ rounds, plain }: { rounds: ReturnType<typeof mockRounds>; plain?: boolean }) {
  return (
    <ol className={plain ? undefined : "stack-lg"}>
      {rounds.map((r, i) => (
        <li key={i} className="stack-sm">
          <h3>{r.question}</h3>
          <p className="plain-text muted">{r.answer}</p>
          {plain ? null : (
            <div className="panel">
              <Feedback title="Feedback" turn={r.feedback} />
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

function Feedback({ title, turn: t }: { title: string; turn: MockTurn }) {
  return (
    <>
      <div className="row-between">
        <h2>{title}</h2>
        {t.rating ? <span className="strong">{t.rating} out of 5</span> : null}
      </div>
      {t.feedback ? <p className="plain-text">{t.feedback}</p> : null}
      {t.strengths?.length ? (
        <>
          <h3 className="teal">What worked</h3>
          {t.strengths.map((x, j) => (
            <p key={j}>{x}</p>
          ))}
        </>
      ) : null}
      {t.improvements?.length ? (
        <>
          <h3 className="due">Try next time</h3>
          {t.improvements.map((x, j) => (
            <p key={j}>{x}</p>
          ))}
        </>
      ) : null}
    </>
  );
}
