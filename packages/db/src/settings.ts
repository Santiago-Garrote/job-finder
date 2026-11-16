import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./client.ts";
import { setting } from "./schema.ts";

/** Safeguards for the auto-apply worker. Defaults are deliberately conservative. */
export const ApplySettings = z.object({
  /** Kill switch: when false the worker stops before its next application. */
  enabled: z.boolean().default(false),
  /** Fill forms and screenshot, but never click submit. */
  dryRun: z.boolean().default(true),
  /** Per day, by lane or site. 0 = no limit. */
  dailyCap: z.record(z.string(), z.number().int().nonnegative()).default({
    linkedin: 15,
    greenhouse: 30,
    lever: 30,
    ashby: 30,
    workable: 30,
    freelancer: 10,
    /** Outside LinkedIn: company sites and emails together. */
    other: 30,
  }),
  /** Applications by email (postings that say "email us"): their own dry run, since an email can't be taken back. */
  email: z
    .object({
      /** Write the email, but don't send it. */
      dryRun: z.boolean().default(true),
    })
    .default({ dryRun: true }),
  /** Freelancer.com bids: their own switch and dry run, since they're a different risk from applications. */
  bidding: z
    .object({
      enabled: z.boolean().default(true),
      /** Decide and write the proposal, but don't place the bid. */
      dryRun: z.boolean().default(true),
    })
    .default({ enabled: true, dryRun: true }),
  /** When the AI navigator is stuck on a company site, let it see a screenshot of the page (slower, more AI usage). */
  seePage: z.boolean().default(true),
  /** Open a visible browser window while applying (local use). Off on a headless server. */
  showBrowser: z.boolean().default(true),
  /** Random pause between applications, seconds. */
  minGapSeconds: z.number().int().nonnegative().default(90),
  maxGapSeconds: z.number().int().nonnegative().default(300),
});
export type ApplySettings = z.infer<typeof ApplySettings>;

/** A daily limit of 0 means none. */
export const NO_LIMIT = 0;

/** Whether today's count has used up a daily limit (never, for no limit). */
export const capReached = (count: number, cap: number) => cap !== NO_LIMIT && count >= cap;

/** A daily limit for people: "no limit" or the number. */
export const capLabel = (cap: number) => (cap === NO_LIMIT ? "no limit" : String(cap));

export async function getApplySettings(db: Db): Promise<ApplySettings> {
  const [row] = await db.select().from(setting).where(eq(setting.key, "apply"));
  return ApplySettings.parse(row?.value ?? {});
}

export async function setApplySettings(db: Db, value: Partial<ApplySettings>): Promise<ApplySettings> {
  const current = await getApplySettings(db);
  // Daily limits merge by key: a part of Settings sends only its own.
  const next = ApplySettings.parse({ ...current, ...value, dailyCap: { ...current.dailyCap, ...value.dailyCap } });
  await db.insert(setting).values({ key: "apply", value: next }).onConflictDoUpdate({ target: setting.key, set: { value: next } });
  return next;
}
