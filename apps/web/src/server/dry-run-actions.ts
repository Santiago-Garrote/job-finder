"use server";

import { campaign, getApplySettings, setApplySettings } from "@jf/db";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "./db";

/** Switch one thing between dry run and live: "apply" (LinkedIn and company sites), "email", "bidding" or "campaign:<id>". */
export async function setDryRun(key: string, dry: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  if (key === "apply") await setApplySettings(db, { dryRun: dry });
  else if (key === "email") await setApplySettings(db, { email: { dryRun: dry } });
  else if (key === "bidding") await setApplySettings(db, { bidding: { ...(await getApplySettings(db)).bidding, dryRun: dry } });
  else if (key.startsWith("campaign:")) await db.update(campaign).set({ dryRun: dry }).where(eq(campaign.id, key.slice("campaign:".length)));
  else return { ok: false, error: "Unknown switch." };
  revalidatePath("/", "layout");
  return { ok: true };
}
