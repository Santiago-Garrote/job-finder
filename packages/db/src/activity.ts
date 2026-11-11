import { lt, sql } from "drizzle-orm";
import type { Db } from "./client.ts";
import { activity } from "./schema.ts";

export type ActivityLevel = (typeof activity.$inferInsert)["level"];

export interface ActivityLine {
  message: string;
  level?: ActivityLevel;
  detail?: boolean;
  applicationId?: string | null;
  jobId?: string | null;
}

/** Words that make a line worth noticing, when the caller didn't say. */
const ERROR = /\bfailed\b|\berror\b|crash|exception/i;
const WARN = /couldn't|can't|not logged in|logged out|limit (of|reached)|rate.?limit|paused|refused|needs_attention|external:|captcha|security check/i;

export function levelOf(message: string): ActivityLevel {
  return ERROR.test(message) ? "error" : WARN.test(message) ? "warn" : "info";
}

/** One line on the Activity page. Never throws: logging mustn't break the work it describes. */
export async function recordActivity(db: Db, line: ActivityLine): Promise<void> {
  await db
    .insert(activity)
    .values({
      message: line.message.slice(0, 4000),
      level: line.level ?? levelOf(line.message),
      detail: line.detail ?? false,
      applicationId: line.applicationId ?? null,
      jobId: line.jobId ?? null,
    })
    .catch(() => {});
}

/** Drop lines older than `days`. */
export async function pruneActivity(db: Db, days = 30): Promise<number> {
  const rows = await db
    .delete(activity)
    .where(lt(activity.at, sql`now() - make_interval(days => ${days})`))
    .returning({ id: activity.id });
  return rows.length;
}
