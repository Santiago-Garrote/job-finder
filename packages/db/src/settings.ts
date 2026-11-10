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
  dailyCap: z.record(z.string(), z.number().int().nonnegative()).default({
    linkedin: 15,
    greenhouse: 30,
    lever: 30,
    ashby: 30,
    workable: 30,
  }),
  /** Open a visible browser window while applying (local use). Off on a headless server. */
  showBrowser: z.boolean().default(true),
  /** Random pause between applications, seconds. */
  minGapSeconds: z.number().int().nonnegative().default(90),
  maxGapSeconds: z.number().int().nonnegative().default(300),
});
export type ApplySettings = z.infer<typeof ApplySettings>;

export async function getApplySettings(db: Db): Promise<ApplySettings> {
  const [row] = await db.select().from(setting).where(eq(setting.key, "apply"));
  return ApplySettings.parse(row?.value ?? {});
}

export async function setApplySettings(db: Db, value: Partial<ApplySettings>): Promise<ApplySettings> {
  const next = ApplySettings.parse({ ...(await getApplySettings(db)), ...value });
  await db.insert(setting).values({ key: "apply", value: next }).onConflictDoUpdate({ target: setting.key, set: { value: next } });
  return next;
}
