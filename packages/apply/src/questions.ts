import { writeFile } from "node:fs/promises";
import path from "node:path";
import { allIds, IdMaker, Profile } from "@jf/core";
import { application, pendingQuestion, profile, type Db } from "@jf/db";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { matchScreening } from "./answer.ts";
import type { UnansweredQuestion } from "./easy-apply.ts";
import { DOCUMENT_PREFIX, documentsDir } from "./storage.ts";

const questionKey = (q: string) => q.toLowerCase().replace(/\s+/g, " ").trim();

/** Remember required questions an application couldn't answer, so you can answer them once. */
export async function recordPendingQuestions(db: Db, questions: UnansweredQuestion[], jobId: string) {
  // A dropdown's placeholder ("Select...", "Seleccioná") isn't a question anyone can answer.
  for (const q of questions.filter((x) => !/^(select|seleccion[aá]r?|elegir|choose)\b\W*$/i.test(x.question.trim()))) {
    await db
      .insert(pendingQuestion)
      .values({ question: q.question, key: questionKey(q.question), kind: q.kind, options: q.options, lastJobId: jobId })
      .onConflictDoUpdate({
        target: pendingQuestion.key,
        set: {
          timesAsked: sql`${pendingQuestion.timesAsked} + 1`,
          lastSeenAt: new Date(),
          lastJobId: jobId,
          options: q.options,
        },
      });
  }
}

/** Questions an earlier attempt stopped on that this attempt answered by itself: off the list of questions for you. */
export async function forgetAnsweredQuestions(db: Db, before: string[] | null | undefined, stillMissing: UnansweredQuestion[] = []) {
  const still = new Set(stillMissing.map((q) => questionKey(q.question)));
  const answered = (before ?? []).map(questionKey).filter((k) => !still.has(k));
  if (answered.length) await db.delete(pendingQuestion).where(inArray(pendingQuestion.key, answered));
}

/**
 * Save an answer as a screening answer in the profile (updating one that already
 * covers the question), drop the pending question, and put back in the queue every
 * application that was only waiting on questions that are now answered.
 */
export async function answerPendingQuestion(db: Db, id: string, answer: string): Promise<{ requeued: number }> {
  const text = answer.trim();
  if (!text) throw new Error("Write an answer first.");
  const [q] = await db.select().from(pendingQuestion).where(eq(pendingQuestion.id, id));
  if (!q) throw new Error("That question was already answered.");
  const [row] = await db.select().from(profile).where(eq(profile.id, 1));
  const parsed = Profile.safeParse(row?.data);
  if (!parsed.success) throw new Error("Save your profile first.");

  const p = parsed.data;
  const existing = matchScreening(q.question, p.screeningAnswers);
  const screeningAnswers = existing
    ? p.screeningAnswers.map((a) => (a.id === existing.id ? { ...a, answer: text } : a))
    : [...p.screeningAnswers, { id: new IdMaker(allIds(p)).make(q.question.slice(0, 40)), question: q.question, answer: text, aliases: [] }];
  const next: Profile = { ...p, screeningAnswers };

  await db.update(profile).set({ data: next, version: sql`${profile.version} + 1`, updatedAt: new Date() }).where(eq(profile.id, 1));
  await db.delete(pendingQuestion).where(eq(pendingQuestion.id, id));
  return { requeued: await requeueAnswered(db, next) };
}

/** Applications stopped on unanswered questions whose questions all have answers now → started again by the worker. */
export async function requeueAnswered(db: Db, p: Profile): Promise<number> {
  const waiting = await db
    .select({ id: application.id, missing: application.missing })
    .from(application)
    .where(and(eq(application.status, "needs_attention"), isNotNull(application.missing)));
  let n = 0;
  for (const a of waiting) {
    if (!a.missing?.every((question) => matchScreening(question, p.screeningAnswers))) continue;
    await db.update(application).set({ status: "queued", error: null, missing: null, retryNow: true, handoff: null }).where(eq(application.id, a.id));
    n++;
  }
  return n;
}

/**
 * After the profile is saved: drop pending questions that a screening answer now covers
 * and re-queue the applications that were waiting on them.
 */
export async function syncPendingQuestions(db: Db, p: Profile): Promise<{ answered: number; requeued: number }> {
  const pending = await db.select({ id: pendingQuestion.id, question: pendingQuestion.question }).from(pendingQuestion);
  const answered = pending.filter((q) => matchScreening(q.question, p.screeningAnswers));
  for (const q of answered) await db.delete(pendingQuestion).where(eq(pendingQuestion.id, q.id));
  return { answered: answered.length, requeued: await requeueAnswered(db, p) };
}

/**
 * Answer an upload question (transcripts, a certificate) with a file: it's stored under
 * STORAGE_DIR/documents and saved as a "file:<name>" screening answer, so every later
 * form asking for it gets the same file.
 */
export async function answerPendingQuestionWithFile(
  db: Db,
  id: string,
  file: { name: string; bytes: Uint8Array },
): Promise<{ requeued: number; answer: string }> {
  // Keep the original name (employers see it), minus anything path-like.
  const name = path.basename(file.name).replace(/[^\w .()-]+/g, "_").slice(0, 120) || "document";
  if (!/\.(pdf|docx?|rtf|txt|csv|png|jpe?g)$/i.test(name)) throw new Error("Upload a PDF, Word, RTF, TXT or CSV document (or an image).");
  // A runtime data folder (STORAGE_DIR), not something to bundle.
  await writeFile(path.join(/*turbopackIgnore: true*/ await documentsDir(), name), file.bytes);
  const answer = `${DOCUMENT_PREFIX}${name}`;
  const { requeued } = await answerPendingQuestion(db, id, answer);
  return { requeued, answer };
}
