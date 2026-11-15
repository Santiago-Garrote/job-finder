import type { Db } from "./client.ts";
import { applyAttempt } from "./schema.ts";

export type AttemptLine = Omit<typeof applyAttempt.$inferInsert, "id" | "at">;

/** One finished attempt, for the Automation page. Never throws: counting mustn't break the work it counts. */
export async function recordAttempt(db: Db, line: AttemptLine): Promise<void> {
  await db
    .insert(applyAttempt)
    .values({ ...line, note: line.note?.slice(0, 1000) ?? null })
    .catch(() => {});
}
