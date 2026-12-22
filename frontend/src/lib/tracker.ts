// SPDX-License-Identifier: Apache-2.0
/** Tracker client: types, queries, and pure helpers (money, dates, board, agenda). */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, apiUpload } from "./api";

// --- types (mirror backend/careerline/tracker/schemas.py) ----------------------------------

export const STAGES = [
  "saved",
  "applied",
  "screening",
  "interviewing",
  "offer",
  "accepted",
  "rejected",
  "withdrawn",
] as const;
export type Stage = (typeof STAGES)[number];
export const OPEN_STAGES: Stage[] = ["saved", "applied", "screening", "interviewing", "offer"];
export const CLOSED_STAGES: Stage[] = ["accepted", "rejected", "withdrawn"];

export const STAGE_LABEL: Record<Stage, string> = {
  saved: "Saved",
  applied: "Applied",
  screening: "Screening",
  interviewing: "Interviewing",
  offer: "Offer",
  accepted: "Accepted",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};

export const WORK_MODE_LABEL: Record<WorkMode, string> = { onsite: "On-site", hybrid: "Hybrid", remote: "Remote" };

export const ROLE_LABEL: Record<ContactRole, string> = {
  recruiter: "Recruiter",
  hiring_manager: "Hiring manager",
  interviewer: "Interviewer",
  referrer: "Referred you",
  other: "Other",
};

export const REMINDER_KINDS: { value: ReminderKind; label: string }[] = [
  { value: "follow_up", label: "Follow-up" },
  { value: "deadline", label: "Deadline" },
  { value: "interview", label: "Interview" },
  { value: "task", label: "Task" },
];

export type PayPeriod = "hour" | "year";
export type WorkMode = "onsite" | "hybrid" | "remote";
export type Priority = "low" | "normal" | "high";
export type EventKind = "stage_change" | "note" | "sent" | "interview" | "contact" | "other";
export type ContactRole = "recruiter" | "hiring_manager" | "interviewer" | "referrer" | "other";
export type ReferralStatus = "to_ask" | "asked" | "agreed" | "submitted" | "declined";
export type ReminderKind = "follow_up" | "deadline" | "interview" | "task";

export interface ApplicationFields {
  title: string;
  company: string;
  location: string;
  work_mode: WorkMode | null;
  job_url: string;
  source: string;
  pay_min_cents: number | null;
  pay_max_cents: number | null;
  pay_period: PayPeriod | null;
  currency: string;
  description: string;
  applied_on: string | null;
  deadline: string | null;
  priority: Priority;
}

export interface Application extends ApplicationFields {
  id: string;
  stage: Stage;
  stage_changed_at: string;
  created_at: string;
  updated_at: string;
}

export interface DueItem {
  due_on: string;
  due_time: string | null;
  title: string;
  source: string;
}

export interface ApplicationSummary {
  id: string;
  title: string;
  company: string;
  location: string;
  work_mode: WorkMode | null;
  pay_min_cents: number | null;
  pay_max_cents: number | null;
  pay_period: PayPeriod | null;
  currency: string;
  stage: Stage;
  stage_changed_at: string;
  applied_on: string | null;
  deadline: string | null;
  priority: Priority;
  updated_at: string;
  last_activity_at: string;
  next_due: DueItem | null;
  contact_count: number;
  has_offer: boolean;
}

export interface Attachment {
  id: string;
  application_id: string;
  event_id: string | null;
  filename: string;
  mime: string;
  size_bytes: number;
  created_at: string;
  /** A copy of what was sent, kept as it was that day. */
  sent_copy?: boolean;
}

export interface EventData {
  materials?: string;
  interview_format?: "phone" | "video" | "onsite" | "other";
  with_whom?: string;
  channel?: "email" | "phone" | "message" | "in_person" | "other";
  from?: Stage | null;
  to?: Stage;
}

export interface TimelineEvent {
  id: string;
  application_id: string;
  kind: EventKind;
  occurred_at: string;
  title: string;
  body: string;
  data: EventData;
  attachments: Attachment[];
}

export interface ContactLink {
  application_id: string;
  role: ContactRole;
  title: string;
  company: string;
  stage: Stage;
}

export interface Contact {
  id: string;
  name: string;
  company: string;
  title: string;
  email: string;
  phone: string;
  linkedin_url: string;
  notes: string;
  links: ContactLink[];
}

export type ContactInput = Omit<Contact, "id" | "links">;

export interface Referral {
  id: string;
  application_id: string;
  contact_id: string;
  contact_name: string;
  status: ReferralStatus;
  asked_on: string | null;
  referred_on: string | null;
  follow_up_on: string | null;
  notes: string;
}

export interface Reminder {
  id: string;
  title: string;
  kind: ReminderKind;
  due_on: string;
  due_time: string | null;
  application_id: string | null;
  contact_id: string | null;
  notes: string;
  done_at: string | null;
}

export interface ReminderInput {
  title: string;
  kind: ReminderKind;
  due_on: string;
  due_time: string | null;
  application_id: string | null;
  contact_id?: string | null;
  notes?: string;
}

export interface AgendaItem {
  source: "reminder" | "application_deadline" | "offer_deadline" | "referral_follow_up";
  id: string;
  title: string;
  kind: string;
  due_on: string;
  due_time: string | null;
  application_id: string | null;
  application_title: string;
  company: string;
  contact_id: string | null;
  contact_name: string;
}

export interface OfferInput {
  currency: string;
  base_cents: number;
  base_period: PayPeriod;
  hours_per_week: number;
  bonus_cents: number | null;
  bonus_notes: string;
  equity_notes: string;
  pto_days: number | null;
  schedule: string;
  commute_minutes: number | null;
  growth_notes: string;
  benefits_notes: string;
  deadline: string | null;
}

export interface Offer extends OfferInput {
  id: string;
  application_id: string;
  application_title: string;
  company: string;
  stage: Stage;
  annual_cents: number;
  hourly_cents: number;
  total_annual_cents: number;
}

export interface ApplicationDetail {
  application: Application;
  events: TimelineEvent[];
  attachments: Attachment[];
  contacts: { contact: Contact; role: ContactRole }[];
  referrals: Referral[];
  reminders: Reminder[];
  offer: Offer | null;
}

export interface TrackerSummary {
  stages: Record<Stage, number>;
  open_total: number;
  overdue: number;
  due_today: number;
}

// --- dates ---------------------------------------------------------------------------------

/** Today's date in the browser's time zone, as YYYY-MM-DD. */
export function localToday(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return localToday(new Date(y!, m! - 1, d! + days));
}

export function daysBetween(fromIso: string, toIso: string): number {
  const [y1, m1, d1] = fromIso.split("-").map(Number);
  const [y2, m2, d2] = toIso.split("-").map(Number);
  return Math.round((Date.UTC(y2!, m2! - 1, d2!) - Date.UTC(y1!, m1! - 1, d1!)) / 86_400_000);
}

const LOCALE = "en-US";

function asDate(isoDate: string): Date {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(y!, m! - 1, d!);
}

/** "Dec 29", with the year only when it is more than half a year away in another year. */
export function formatDate(isoDate: string | null | undefined, today: string = localToday()): string {
  if (!isoDate) return "";
  const far = isoDate.slice(0, 4) !== today.slice(0, 4) && Math.abs(daysBetween(today, isoDate)) > 180;
  return asDate(isoDate).toLocaleDateString(LOCALE, {
    month: "short",
    day: "numeric",
    ...(far ? { year: "numeric" } : {}),
  });
}

/** "13:30:00" -> "1:30 PM" */
export function formatTime(time: string): string {
  const [h, m] = time.split(":").map(Number);
  return new Date(2000, 0, 1, h!, m!).toLocaleTimeString(LOCALE, { hour: "numeric", minute: "2-digit" });
}

/** The moment something happened, as a calendar date here. */
export function localDate(timestamp: string): string {
  return timestamp.length <= 10 ? timestamp : localToday(new Date(timestamp));
}

/**
 * For values that may only say a day, like the day a job was posted. Those arrive as midnight UTC and
 * keep their day everywhere. Don't use it for moments: something can really happen at midnight UTC.
 */
export function postedDate(value: string): string {
  return /T00:00:00(\.0+)?(Z|\+00:00)$/.test(value) ? value.slice(0, 10) : localDate(value);
}

/** Today, Tomorrow, the weekday for the next 6 days, then "Dec 29". */
export function formatDay(isoDate: string, today: string = localToday()): string {
  const diff = daysBetween(today, isoDate);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  if (diff > 1 && diff < 7) return asDate(isoDate).toLocaleDateString(LOCALE, { weekday: "long" });
  return formatDate(isoDate, today);
}

/** "Thursday, 1:30 PM", or how late it is. */
export function formatDue(item: Pick<DueItem, "due_on" | "due_time">, today: string = localToday()): string {
  const diff = daysBetween(today, item.due_on);
  if (diff < -1) return `${-diff} days overdue`;
  const day = formatDay(item.due_on, today);
  return item.due_time ? `${day}, ${formatTime(item.due_time)}` : day;
}

/** The same, for the middle of a sentence: "due today", "due Thursday, 1:30 PM". */
export function dueInWords(item: Pick<DueItem, "due_on" | "due_time">, today: string = localToday()): string {
  return formatDue(item, today).replace(/^(Today|Tomorrow|Yesterday)/, (w) => w.toLowerCase());
}

/** When something happened, for the middle of a sentence: "today", "yesterday", "4 days ago", "Nov 22". */
export function formatAgo(timestamp: string, today: string = localToday()): string {
  const date = localDate(timestamp);
  const ago = daysBetween(date, today);
  if (ago === 0) return "today";
  if (ago === 1) return "yesterday";
  if (ago > 1 && ago < 7) return `${ago} days ago`;
  return formatDate(date, today);
}

/** The same with the time while it's recent, to tell two versions from one day apart: "today, 3:10 PM". */
export function formatAgoTime(timestamp: string, today: string = localToday()): string {
  const day = formatAgo(timestamp, today);
  if (timestamp.length <= 10 || !/^(today|yesterday)$/.test(day)) return day;
  const at = new Date(timestamp);
  return `${day}, ${formatTime(`${at.getHours()}:${at.getMinutes()}`)}`;
}

/** The next thing to do, in a few words. Deadlines come without a title of their own worth showing. */
export function nextStep(due: DueItem): string {
  if (due.source === "application_deadline") return "Apply";
  if (due.source === "offer_deadline") return "Decide on the offer";
  return due.title;
}

/** The same with its day: "Apply by Dec 29", "Decide by Sunday", "Send a thank-you note, tomorrow". */
export function nextStepLine(due: DueItem, today: string = localToday()): string {
  const day = dueInWords(due, today);
  const verb = { application_deadline: "Apply", offer_deadline: "Decide" }[due.source];
  if (!verb) return `${due.title}, ${day}`;
  if (due.due_on < today) return `${verb}: ${day}`;
  return due.due_on === today ? `${verb} today` : `${verb} by ${day}`;
}

export function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export type AgendaGroup = "overdue" | "today" | "week" | "later";

export function agendaGroup(dueOn: string, today: string): AgendaGroup {
  const diff = daysBetween(today, dueOn);
  if (diff < 0) return "overdue";
  if (diff === 0) return "today";
  if (diff <= 7) return "week";
  return "later";
}

/** Due now, or an offer to answer within a week. Those can't be moved, so they stand out sooner. */
export function isPressing(due: Pick<DueItem, "due_on" | "source">, today: string): boolean {
  return due.due_on <= today || (due.source === "offer_deadline" && agendaGroup(due.due_on, today) === "week");
}

// --- money ---------------------------------------------------------------------------------

/** "52.50", "$1,200", "110000" -> cents. Blank -> null. Invalid -> NaN. */
export function parseMoney(input: string): number | null {
  const cleaned = input.replace(/[\s,$€£]/g, "");
  if (!cleaned) return null;
  if (!/^\d+(\.\d{0,2})?$/.test(cleaned)) return Number.NaN;
  const [whole, frac = ""] = cleaned.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

export function centsToInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "";
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

export function formatMoney(cents: number, currency = "USD", compact = false): string {
  const value = cents / 100;
  try {
    return new Intl.NumberFormat(LOCALE, {
      style: "currency",
      currency,
      notation: compact && value >= 10_000 ? "compact" : "standard",
      maximumFractionDigits: compact || cents % 100 === 0 ? 0 : 2,
      minimumFractionDigits: compact || cents % 100 === 0 ? 0 : 2,
    }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

/** "$88K to $102K a year", "$46 to $54 an hour", or "" when the pay isn't known. */
export function formatPay(
  p: Pick<ApplicationSummary, "pay_min_cents" | "pay_max_cents" | "pay_period" | "currency">,
): string {
  const lo = p.pay_min_cents ?? null;
  const hi = p.pay_max_cents ?? null;
  if (lo === null && hi === null) return "";
  const money = (cents: number) => formatMoney(cents, p.currency, p.pay_period === "year");
  const suffix = p.pay_period === "hour" ? " an hour" : p.pay_period === "year" ? " a year" : "";
  if (lo !== null && hi !== null && lo !== hi) return `${money(lo)} to ${money(hi)}${suffix}`;
  return `${money((lo ?? hi)!)}${suffix}`;
}

export const WEEKS_PER_YEAR = 52;

export function annualCents(base: number, period: PayPeriod, hoursPerWeek: number): number {
  return period === "year" ? base : base * hoursPerWeek * WEEKS_PER_YEAR;
}

export function hourlyCents(base: number, period: PayPeriod, hoursPerWeek: number): number {
  if (period === "hour") return base;
  const hours = hoursPerWeek * WEEKS_PER_YEAR;
  return Math.floor((base + Math.floor(hours / 2)) / hours);
}

// --- board ----------------------------------------------------------------------------------

function dueKey(a: ApplicationSummary): string {
  return a.next_due ? `${a.next_due.due_on}T${a.next_due.due_time ?? "99:99"}` : "9999-12-31T99:99";
}

/** Next due item first (none last), then most recent activity. */
export function sortForBoard(apps: ApplicationSummary[]): ApplicationSummary[] {
  return [...apps].sort((a, b) => {
    const due = dueKey(a).localeCompare(dueKey(b));
    if (due !== 0) return due;
    return b.last_activity_at.localeCompare(a.last_activity_at);
  });
}

export function groupByStage(apps: ApplicationSummary[]): Record<Stage, ApplicationSummary[]> {
  const out = Object.fromEntries(STAGES.map((s) => [s, [] as ApplicationSummary[]])) as Record<
    Stage,
    ApplicationSummary[]
  >;
  for (const a of apps) out[a.stage].push(a);
  for (const s of STAGES) out[s] = sortForBoard(out[s]);
  return out;
}

/** When each stage was reached, from the timeline. The applied date you typed in wins. */
export function stageDates(detail: Pick<ApplicationDetail, "application" | "events">): Partial<Record<Stage, string>> {
  const out: Partial<Record<Stage, string>> = {};
  const moves = detail.events.filter((e) => e.kind === "stage_change" && e.data.to);
  for (const e of [...moves].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))) {
    out[e.data.to!] = localDate(e.occurred_at);
  }
  if (detail.application.applied_on) out.applied = detail.application.applied_on;
  return out;
}

export function daysInStage(stageChangedAt: string, now: Date = new Date()): number {
  return Math.max(0, Math.floor((now.getTime() - new Date(stageChangedAt).getTime()) / 86_400_000));
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

export const ATTACHMENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  txt: "text/plain",
};

export function attachmentType(file: Pick<File, "name">): string | null {
  return ATTACHMENT_TYPES[file.name.toLowerCase().split(".").pop() ?? ""] ?? null;
}

// --- queries & mutations ----------------------------------------------------------------

export const trackerKeys = {
  all: ["tracker"] as const,
  applications: ["tracker", "applications"] as const,
  application: (id: string) => ["tracker", "applications", id] as const,
  contacts: ["tracker", "contacts"] as const,
  agenda: (today: string, days: number) => ["tracker", "agenda", today, days] as const,
  offers: ["tracker", "offers"] as const,
  summary: (today: string) => ["tracker", "summary", today] as const,
};

export function useApplications() {
  return useQuery({
    queryKey: trackerKeys.applications,
    queryFn: () => api<ApplicationSummary[]>("/tracker/applications"),
  });
}

export function useApplication(id: string) {
  return useQuery({
    queryKey: trackerKeys.application(id),
    queryFn: () => api<ApplicationDetail>(`/tracker/applications/${id}`),
  });
}

export function useContacts() {
  return useQuery({ queryKey: trackerKeys.contacts, queryFn: () => api<Contact[]>("/tracker/contacts") });
}

export function useAgenda(today: string, days = 60) {
  return useQuery({
    queryKey: trackerKeys.agenda(today, days),
    queryFn: () => api<AgendaItem[]>(`/tracker/agenda?today=${today}&days=${days}`),
  });
}

export function useOffers() {
  return useQuery({ queryKey: trackerKeys.offers, queryFn: () => api<Offer[]>("/tracker/offers") });
}

export function useTrackerSummary(today: string) {
  return useQuery({
    queryKey: trackerKeys.summary(today),
    queryFn: () => api<TrackerSummary>(`/tracker/summary?today=${today}`),
  });
}

export function useTrackerMutations() {
  const qc = useQueryClient();
  const onSuccess = () => qc.invalidateQueries({ queryKey: trackerKeys.all });
  const m = <TVars, TResult>(fn: (v: TVars) => Promise<TResult>) => ({ mutationFn: fn, onSuccess });
  return {
    createApplication: useMutation(
      m((body: Partial<ApplicationFields> & { title: string; stage?: Stage }) =>
        api<Application>("/tracker/applications", { method: "POST", body }),
      ),
    ),
    updateApplication: useMutation(
      m(({ id, body }: { id: string; body: Partial<ApplicationFields> }) =>
        api<Application>(`/tracker/applications/${id}`, { method: "PATCH", body }),
      ),
    ),
    moveStage: useMutation(
      m(({ id, stage, note, documentIds }: { id: string; stage: Stage; note?: string; documentIds?: string[] }) =>
        api<Application>(`/tracker/applications/${id}/stage`, {
          method: "POST",
          body: {
            stage,
            note: note ?? "",
            today: localToday(),
            ...(documentIds?.length ? { document_ids: documentIds } : {}),
          },
        }),
      ),
    ),
    deleteApplication: useMutation({
      mutationFn: (id: string) => api<void>(`/tracker/applications/${id}`, { method: "DELETE" }),
      // Not waited for: the page that was open belongs to the application that's gone.
      onSuccess: () => void onSuccess(),
    }),
    addEvent: useMutation(
      m(({ applicationId, body }: { applicationId: string; body: Partial<TimelineEvent> & { kind: EventKind } }) =>
        api<TimelineEvent>(`/tracker/applications/${applicationId}/events`, { method: "POST", body }),
      ),
    ),
    deleteEvent: useMutation(m((id: string) => api<void>(`/tracker/events/${id}`, { method: "DELETE" }))),
    upload: useMutation(
      m(({ applicationId, file, eventId }: { applicationId: string; file: File; eventId?: string }) => {
        const type = attachmentType(file);
        if (!type) throw new ApiError(415, "unsupported_file", "Attach a PDF, Word, PNG, JPEG, or text file.");
        const q = eventId ? `?event_id=${eventId}` : "";
        return apiUpload<Attachment>(
          `/tracker/applications/${applicationId}/attachments${q}`,
          file,
          type,
          file.name,
          "That file is too large. The limit is 10 MB.",
        );
      }),
    ),
    deleteAttachment: useMutation(
      m((id: string) => api<void>(`/tracker/attachments/${id}`, { method: "DELETE" })),
    ),
    createContact: useMutation(
      m((body: Partial<ContactInput> & { name: string }) => api<Contact>("/tracker/contacts", { method: "POST", body })),
    ),
    updateContact: useMutation(
      m(({ id, body }: { id: string; body: Partial<ContactInput> }) =>
        api<Contact>(`/tracker/contacts/${id}`, { method: "PATCH", body }),
      ),
    ),
    deleteContact: useMutation(m((id: string) => api<void>(`/tracker/contacts/${id}`, { method: "DELETE" }))),
    linkContact: useMutation(
      m(({ applicationId, contactId, role }: { applicationId: string; contactId: string; role: ContactRole }) =>
        api(`/tracker/applications/${applicationId}/contacts/${contactId}`, { method: "PUT", body: { role } }),
      ),
    ),
    unlinkContact: useMutation(
      m(({ applicationId, contactId }: { applicationId: string; contactId: string }) =>
        api<void>(`/tracker/applications/${applicationId}/contacts/${contactId}`, { method: "DELETE" }),
      ),
    ),
    addReferral: useMutation(
      m(({ applicationId, body }: { applicationId: string; body: Partial<Referral> & { contact_id: string } }) =>
        api<Referral>(`/tracker/applications/${applicationId}/referrals`, { method: "POST", body }),
      ),
    ),
    updateReferral: useMutation(
      m(({ id, body }: { id: string; body: Partial<Referral> }) =>
        api<Referral>(`/tracker/referrals/${id}`, { method: "PATCH", body }),
      ),
    ),
    deleteReferral: useMutation(m((id: string) => api<void>(`/tracker/referrals/${id}`, { method: "DELETE" }))),
    addReminder: useMutation(m((body: ReminderInput) => api<Reminder>("/tracker/reminders", { method: "POST", body }))),
    updateReminder: useMutation(
      m(({ id, body }: { id: string; body: Partial<ReminderInput> & { done?: boolean } }) =>
        api<Reminder>(`/tracker/reminders/${id}`, { method: "PATCH", body }),
      ),
    ),
    deleteReminder: useMutation(m((id: string) => api<void>(`/tracker/reminders/${id}`, { method: "DELETE" }))),
    saveOffer: useMutation(
      m(({ applicationId, body }: { applicationId: string; body: OfferInput }) =>
        api<Offer>(`/tracker/applications/${applicationId}/offer`, { method: "PUT", body }),
      ),
    ),
    deleteOffer: useMutation(
      m((applicationId: string) => api<void>(`/tracker/applications/${applicationId}/offer`, { method: "DELETE" })),
    ),
  };
}

/** Interviews, reminders and deadlines as a calendar file. */
export const CALENDAR_URL = "/api/v1/tracker/calendar.ics";

export function downloadUrl(attachmentId: string): string {
  return `/api/v1/tracker/attachments/${attachmentId}/download`;
}
