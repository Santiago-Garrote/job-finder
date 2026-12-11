import { asc, sql, type SQL } from "drizzle-orm";
import type { Db } from "./client.ts";
import { jobHunt } from "./schema.ts";

/**
 * Its hunt isn't paused (or it has none). For queries on `search`: a paused hunt's searches
 * don't run and its jobs aren't applied to by themselves.
 */
export const huntActive = (): SQL => sql`not exists (select 1 from "job_hunt" h where h.id = "search"."hunt_id" and h.paused)`;

/**
 * The jobs of a hunt, for queries on `job`: found by one of its searches. The first hunt
 * also has the jobs no hunt claims (a search without a hunt, or no search: one you applied
 * to yourself).
 */
export function jobInHunt(huntId: string, first: boolean): SQL {
  return first
    ? sql`("job"."search_id" is null or exists (select 1 from "search" s where s.id = "job"."search_id" and (s.hunt_id = ${huntId} or s.hunt_id is null)))`
    : sql`exists (select 1 from "search" s where s.id = "job"."search_id" and s.hunt_id = ${huntId})`;
}

/** The first hunt: where jobs and searches no other hunt claims belong. */
export async function firstHuntId(db: Db): Promise<string | null> {
  const [h] = await db.select({ id: jobHunt.id }).from(jobHunt).orderBy(asc(jobHunt.createdAt)).limit(1);
  return h?.id ?? null;
}
