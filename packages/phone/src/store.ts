/**
 * The phone server's view of the database: the rows notes are made from, the actions'
 * changes (the same functions the web app's buttons call), and paired devices. The
 * server only talks to this interface, so tests run it on a fake.
 */
import path from "node:path";
import { answerPendingQuestion, applicationDir, draftPendingAnswer, openHandoffs, type DraftAnswer } from "@jf/apply";
import {
  application,
  confirmSubmitted,
  dismissPhoneNews,
  getPhoneNews,
  job,
  listPhoneNews,
  markApplicationSubmitted,
  pairPhone,
  pendingQuestion,
  phoneByToken,
  prunePhoneNews,
  requestHandoff,
  retryApplication,
  touchPhone,
  updatePhoneNews,
  type Db,
} from "@jf/db";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import type { PhoneOps } from "./actions.ts";
import type { LiveBackend } from "./live.ts";
import type { ApplicationDetail, QuestionDetail } from "./bubble.ts";
import { renderNotes, type NoteSources, type RenderOptions } from "./notes.ts";
import type { Note } from "./protocol.ts";

export interface PhoneBackend {
  sources(): Promise<NoteSources>;
  ops: PhoneOps;
  /** What a bubble page shows beyond its note: the whole question and the jobs asking it. */
  question(id: string): Promise<QuestionDetail | null>;
  /** The AI's answer to a question, for you to check in its bubble; nothing is saved. */
  draft(questionId: string): Promise<DraftAnswer>;
  /** An application as its bubble shows it: the job, what was sent, what stopped it. */
  application(id: string): Promise<ApplicationDetail | null>;
  /** A screenshot's file on disk, for /phone/shot; null when it isn't one of the application's. */
  shot(applicationId: string, file: string): Promise<string | null>;
  /** The live view of a stopped application's window (live.ts). */
  live: LiveBackend;
  /** A pairing code → a new device and its token, or null. */
  pair(code: string, name: string): Promise<{ id: string; token: string } | null>;
  /** The device a token belongs to; null once it's removed. */
  device(token: string): Promise<{ id: string; name: string } | null>;
  touch(deviceId: string): Promise<void>;
  /** Housekeeping, now and then (old news). */
  prune(): Promise<void>;
}

export async function loadNoteSources(db: Db): Promise<NoteSources> {
  const [questions, handoffs, news] = await Promise.all([
    db
      .select({
        id: pendingQuestion.id,
        question: pendingQuestion.question,
        kind: pendingQuestion.kind,
        options: pendingQuestion.options,
        timesAsked: pendingQuestion.timesAsked,
        jobTitle: job.title,
        company: job.company,
      })
      .from(pendingQuestion)
      .leftJoin(job, eq(pendingQuestion.lastJobId, job.id))
      .orderBy(desc(pendingQuestion.timesAsked), pendingQuestion.firstSeenAt),
    db
      .select({ id: application.id, handoff: application.handoff, title: job.title, company: job.company })
      .from(application)
      .innerJoin(job, eq(job.id, application.jobId))
      // Still stopped on you: a cancelled or re-queued application has nothing left to do.
      .where(
        sql`${application.status} in ('needs_attention', 'external') and ${application.handoff} is not null and ${application.handoff}->>'state' <> 'done' and ${application.handoff}->>'kind' <> 'questions'`,
      )
      .orderBy(sql`${application.handoff}->>'at'`),
    listPhoneNews(db),
  ]);
  return {
    questions,
    handoffs: handoffs.map((h) => ({ ...h, handoff: h.handoff! })),
    news: news.map((n) => ({ id: n.id, kind: n.kind, note: n.note })),
  };
}

const questionKey = (q: string) => q.toLowerCase().replace(/\s+/g, " ").trim();

export async function loadQuestion(db: Db, id: string): Promise<QuestionDetail | null> {
  const [q] = await db
    .select({
      id: pendingQuestion.id,
      question: pendingQuestion.question,
      kind: pendingQuestion.kind,
      options: pendingQuestion.options,
      timesAsked: pendingQuestion.timesAsked,
      jobTitle: job.title,
      company: job.company,
    })
    .from(pendingQuestion)
    .leftJoin(job, eq(pendingQuestion.lastJobId, job.id))
    .where(eq(pendingQuestion.id, id));
  if (!q) return null;
  // The applications stopped on it (as the web app's application page matches them).
  const waiting = await db
    .select({ missing: application.missing, title: job.title, company: job.company })
    .from(application)
    .innerJoin(job, eq(job.id, application.jobId))
    .where(and(eq(application.status, "needs_attention"), isNotNull(application.missing)));
  const key = questionKey(q.question);
  const askers = waiting.filter((a) => a.missing?.some((m) => questionKey(m) === key)).map(({ title, company }) => ({ title, company }));
  return { ...q, askers };
}

export async function loadApplication(db: Db, id: string): Promise<ApplicationDetail | null> {
  const [a] = await db
    .select({
      id: application.id,
      title: job.title,
      company: job.company,
      url: job.url,
      answers: application.answers,
      handoff: application.handoff,
      error: application.error,
      artifacts: application.artifacts,
    })
    .from(application)
    .innerJoin(job, eq(job.id, application.jobId))
    .where(eq(application.id, id));
  if (!a) return null;
  return {
    id: a.id,
    title: a.title,
    company: a.company,
    url: a.handoff?.url ?? a.url,
    answers: (a.answers ?? []).map(({ question, answer }) => ({ question, answer })),
    reason: a.error,
    kind: a.handoff?.kind ?? null,
    screenshots: [...(a.artifacts?.screenshots ?? [])].reverse(),
  };
}

const UUID = /^[0-9a-f-]{36}$/;
const SHOT = /^[\w .-]+\.png$/;

/** Whether a stopped application still waits for you in its window, and what for. */
async function waitingHandoff(db: Db, id: string) {
  if (!UUID.test(id)) return null;
  const [a] = await db
    .select({ title: job.title, company: job.company, handoff: application.handoff, status: application.status })
    .from(application)
    .innerJoin(job, eq(job.id, application.jobId))
    .where(eq(application.id, id));
  if (!a?.handoff || a.handoff.state === "done" || !["needs_attention", "external"].includes(a.status)) return null;
  return { title: a.title, company: a.company, kind: a.handoff.kind };
}

/** Every note that should be on the phone now. */
export async function openNotes(db: Db, o: RenderOptions): Promise<Note[]> {
  return renderNotes(await loadNoteSources(db), o);
}

/** The model answers are written with; without one, "Write with AI" says so. */
export type PhoneLlm = () => Promise<Parameters<typeof draftPendingAnswer>[1]>;

export function dbBackend(db: Db, llm?: PhoneLlm): PhoneBackend {
  return {
    sources: () => loadNoteSources(db),
    question: (id) => loadQuestion(db, id),
    application: (id) => loadApplication(db, id),
    shot: async (id, file) => {
      if (!UUID.test(id) || !SHOT.test(file) || file.includes("..")) return null;
      const [a] = await db.select({ artifacts: application.artifacts }).from(application).where(eq(application.id, id));
      return a?.artifacts?.screenshots?.includes(file) ? path.join(await applicationDir(id), file) : null;
    },
    live: {
      window: (id) => openHandoffs.get(id),
      open: async (id) => (await waitingHandoff(db, id)) !== null && (openHandoffs.has(id) || (await requestHandoff(db, id))),
      waiting: (id) => waitingHandoff(db, id),
    },
    draft: async (id) => {
      if (!llm) throw new Error("The phone server has no AI set up.");
      return draftPendingAnswer(db, await llm(), id);
    },
    ops: {
      answer: (id, value) => answerPendingQuestion(db, id, value),
      confirm: (id) => confirmSubmitted(db, id, "you"),
      retry: (id) => retryApplication(db, id),
      handoff: (id) => requestHandoff(db, id),
      submitted: (id) => markApplicationSubmitted(db, id),
      dismiss: (id) => dismissPhoneNews(db, id),
      reply: async (id, status) => {
        const row = await getPhoneNews(db, id);
        return !!row && updatePhoneNews(db, id, { ...row.note, status });
      },
    },
    pair: (code, name) => pairPhone(db, code, name),
    device: (token) => phoneByToken(db, token),
    touch: (id) => touchPhone(db, id),
    prune: () => prunePhoneNews(db),
  };
}
