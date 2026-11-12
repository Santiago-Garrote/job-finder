/**
 * The phone server's view of the database: the rows notes are made from, the actions'
 * changes (the same functions the web app's buttons call), and paired devices. The
 * server only talks to this interface, so tests run it on a fake.
 */
import { answerPendingQuestion } from "@jf/apply";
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
import { desc, eq, sql } from "drizzle-orm";
import type { PhoneOps } from "./actions.ts";
import { renderNotes, type NoteSources, type RenderOptions } from "./notes.ts";
import type { Note } from "./protocol.ts";

export interface PhoneBackend {
  sources(): Promise<NoteSources>;
  ops: PhoneOps;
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

/** Every note that should be on the phone now. */
export async function openNotes(db: Db, o: RenderOptions): Promise<Note[]> {
  return renderNotes(await loadNoteSources(db), o);
}

export function dbBackend(db: Db): PhoneBackend {
  return {
    sources: () => loadNoteSources(db),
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
