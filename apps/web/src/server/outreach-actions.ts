"use server";

import {
  CAMPAIGN_KINDS,
  CHANNELS,
  campaign,
  contactPoint,
  material,
  outreachEvent,
  outreachMessage,
  REPLY_CLASSES,
  target,
  TARGET_STAGES,
  type CampaignChannels,
} from "@jf/db";
import { cancelPending, checkContext, checkMessage, createDraft, dedupKey, importTargets, markSent, parseTargets, senderName, setStage, stageAfterReply, stopsContact } from "@jf/outreach";
import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "./db";
import { getLlm } from "./llm";

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const refresh = () => {
  revalidatePath("/campaigns", "layout");
  revalidatePath("/today");
};
const fail = (e: unknown): { ok: false; error: string } => ({ ok: false, error: e instanceof Error ? e.message : String(e) });

const ChannelSettings = z.object({ mode: z.enum(["draft", "approve", "auto"]), dailyCap: z.number().int().min(0).max(200), gapMinutes: z.number().int().min(0).max(1440) });

const CampaignInput = z.object({
  name: z.string().trim().min(1, "Give it a name."),
  kind: z.enum(CAMPAIGN_KINDS),
  goal: z.string(),
  yes: z.string(),
  targetProfile: z.string(),
  facts: z.string(),
  guidelines: z.string(),
  lang: z.string().trim().min(2),
  signature: z.string(),
  channels: z.partialRecord(z.enum(CHANNELS), ChannelSettings),
  followUp: z.object({ days: z.array(z.number().int().min(1).max(90)).max(5) }),
  autoReply: z.boolean(),
  dryRun: z.boolean(),
  sendWindow: z.object({ fromHour: z.number().int().min(0).max(23), toHour: z.number().int().min(1).max(24), weekdaysOnly: z.boolean() }),
  paused: z.boolean(),
});
export type CampaignInput = z.infer<typeof CampaignInput>;

export async function createCampaign(input: { name: string; kind: string }): Promise<Result<{ id: string }>> {
  try {
    const { name, kind } = CampaignInput.pick({ name: true, kind: true }).parse(input);
    const [row] = await db.insert(campaign).values({ name, kind }).returning({ id: campaign.id });
    refresh();
    return { ok: true, id: row!.id };
  } catch (e) {
    return fail(e);
  }
}

export async function saveCampaign(id: string, input: CampaignInput): Promise<Result> {
  const parsed = CampaignInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.map((i) => i.message).join(" ") };
  if (parsed.data.sendWindow.toHour <= parsed.data.sendWindow.fromHour) return { ok: false, error: "The sending hours end before they start." };
  await db.update(campaign).set({ ...parsed.data, channels: parsed.data.channels as CampaignChannels }).where(eq(campaign.id, id));
  refresh();
  return { ok: true };
}

export async function deleteCampaign(id: string): Promise<void> {
  await db.delete(campaign).where(eq(campaign.id, id));
  refresh();
}

/** Pasted CSV (with a header row) into the campaign; repeated targets are skipped. */
export async function importTargetsCsv(campaignId: string, text: string): Promise<Result<{ added: number; skipped: number }>> {
  try {
    const rows = parseTargets(text);
    if (!rows.length) return { ok: false, error: "No rows with a name found." };
    const r = await importTargets(db, campaignId, rows, "CSV import");
    refresh();
    return { ok: true, ...r };
  } catch (e) {
    return fail(e);
  }
}

export async function addTarget(campaignId: string, input: { name: string; website: string; email: string; person: string; notes: string }): Promise<Result<{ id: string | null }>> {
  if (!input.name.trim()) return { ok: false, error: "Give it a name." };
  // Added by you: what you typed is verified.
  const r = await importTargets(db, campaignId, [input], "you");
  if (!r.added) return { ok: false, error: "That one is already in this campaign." };
  const [t] = await db.select({ id: target.id }).from(target).where(and(eq(target.campaignId, campaignId), eq(target.dedupKey, dedupKey(input))));
  if (t) {
    await db.update(target).set({ verifiedAt: new Date() }).where(eq(target.id, t.id));
    await db.update(contactPoint).set({ status: "verified", verifiedAt: new Date() }).where(eq(contactPoint.targetId, t.id));
  }
  refresh();
  return { ok: true, id: t?.id ?? null };
}

export async function saveTarget(id: string, input: { name: string; website: string; research: string; fit: string; fitReason: string; lang: string; nextAction: string }): Promise<Result> {
  const name = input.name.trim();
  if (!name) return { ok: false, error: "It needs a name." };
  const fit = input.fit.trim() ? Math.max(0, Math.min(100, Math.round(Number(input.fit)))) : null;
  if (fit !== null && Number.isNaN(fit)) return { ok: false, error: "Fit is a number from 0 to 100." };
  await db
    .update(target)
    .set({
      name,
      website: input.website.trim() || null,
      research: input.research,
      fit,
      fitReason: input.fitReason.trim() || null,
      lang: input.lang.trim() || null,
      nextAction: input.nextAction.trim() || null,
      nextActionAt: input.nextAction.trim() ? new Date() : null,
    })
    .where(eq(target.id, id));
  refresh();
  return { ok: true };
}

/** You checked the name, website and research (or take that back). */
export async function verifyTarget(id: string, verified: boolean): Promise<void> {
  await db.update(target).set({ verifiedAt: verified ? new Date() : null }).where(eq(target.id, id));
  refresh();
}

export async function deleteTarget(id: string): Promise<void> {
  await db.delete(target).where(eq(target.id, id));
  refresh();
}

export async function addContact(targetId: string, input: { channel: string; value: string; person: string; role: string }): Promise<Result> {
  const channel = z.enum(CHANNELS).parse(input.channel);
  const value = channel === "email" ? input.value.trim().toLowerCase() : input.value.trim();
  if (!value) return { ok: false, error: "Where do they get it? An address, a profile URL, a number." };
  await db
    .insert(contactPoint)
    .values({ targetId, channel, value, person: input.person.trim() || null, role: input.role.trim() || null, source: "you", status: "verified", verifiedAt: new Date() })
    .onConflictDoNothing();
  refresh();
  return { ok: true };
}

export async function setContactStatus(id: string, status: "unverified" | "verified" | "wrong"): Promise<void> {
  await db.update(contactPoint).set({ status, verifiedAt: status === "verified" ? new Date() : null }).where(eq(contactPoint.id, id));
  refresh();
}

export async function deleteContact(id: string): Promise<void> {
  await db.delete(contactPoint).where(eq(contactPoint.id, id));
  refresh();
}

export async function addMaterial(targetId: string, input: { label: string; url: string }): Promise<Result> {
  if (!input.label.trim() || !/^https?:\/\//.test(input.url.trim())) return { ok: false, error: "A label and a link (https://…)." };
  await db.insert(material).values({ targetId, kind: "link", label: input.label.trim(), url: input.url.trim() });
  refresh();
  return { ok: true };
}

export async function deleteMaterial(id: string): Promise<void> {
  await db.delete(material).where(eq(material.id, id));
  refresh();
}

/** Your edit of a draft, checked again. */
export async function saveDraft(id: string, input: { subject: string; body: string }): Promise<Result<{ issues: number }>> {
  const [row] = await db.select({ m: outreachMessage, t: target, c: campaign }).from(outreachMessage).innerJoin(target, eq(target.id, outreachMessage.targetId)).innerJoin(campaign, eq(campaign.id, outreachMessage.campaignId)).where(eq(outreachMessage.id, id));
  if (!row || !["draft", "failed"].includes(row.m.status)) return { ok: false, error: "Only a draft can be edited." };
  const mats = await db.select({ label: material.label, url: material.url, kind: material.kind }).from(material).where(eq(material.targetId, row.t.id));
  const issues = checkMessage(input.body, checkContext({ campaign: row.c, target: row.t, person: null, role: null, materials: mats, thread: [], kind: row.m.kind, senderName: await senderName(db) }));
  await db.update(outreachMessage).set({ subject: input.subject.trim() || null, body: input.body.trim(), issues }).where(eq(outreachMessage.id, id));
  refresh();
  return { ok: true, issues: issues.length };
}

/** It goes: the worker sends it within the campaign's hours, caps and gaps. */
export async function approveMessage(id: string): Promise<Result> {
  const [m] = await db
    .update(outreachMessage)
    .set({ status: "approved", approvedBy: "you", sendAfter: null, error: null })
    .where(and(eq(outreachMessage.id, id), inArray(outreachMessage.status, ["draft", "failed"])))
    .returning();
  if (!m) return { ok: false, error: "It isn't a draft any more." };
  await db.insert(outreachEvent).values({ campaignId: m.campaignId, targetId: m.targetId, messageId: m.id, type: "approved", source: "manual" });
  await db.update(target).set({ nextAction: null, nextActionAt: null }).where(eq(target.id, m.targetId));
  refresh();
  return { ok: true };
}

/** You sent it yourself (LinkedIn, WhatsApp, a form). */
export async function markMessageSent(id: string): Promise<void> {
  await markSent(db, id, new Date(), "sent by you");
  const [m] = await db.select({ targetId: outreachMessage.targetId }).from(outreachMessage).where(eq(outreachMessage.id, id));
  if (m) await db.update(target).set({ nextAction: null, nextActionAt: null }).where(eq(target.id, m.targetId));
  refresh();
}

export async function cancelMessage(id: string): Promise<void> {
  await db.update(outreachMessage).set({ status: "cancelled", error: "Cancelled by you." }).where(and(eq(outreachMessage.id, id), inArray(outreachMessage.status, ["draft", "approved", "failed"])));
  refresh();
}

/** Write the first message now instead of waiting for the worker. */
export async function writeFirstNow(targetId: string): Promise<Result> {
  try {
    const [row] = await db.select({ t: target, c: campaign }).from(target).innerJoin(campaign, eq(campaign.id, target.campaignId)).where(eq(target.id, targetId));
    if (!row) return { ok: false, error: "Not found." };
    const r = await createDraft(db, await getLlm(), { campaign: row.c, target: row.t, kind: "first", step: 0, idempotencyKey: `${targetId}:first`, senderName: await senderName(db) });
    if (!r) return { ok: false, error: "It was written before, or there's no way to reach them." };
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function setTargetStage(id: string, stage: string): Promise<void> {
  const to = z.enum(TARGET_STAGES).parse(stage);
  const [t] = await db.select().from(target).where(eq(target.id, id));
  if (!t || t.stage === to) return;
  await setStage(db, t.id, t.campaignId, t.stage, to, new Date(), "manual");
  if (to === "lost" || to === "won") {
    await cancelPending(db, t.id, `Marked ${to}.`, ["first", "followup"]);
    await db.update(target).set({ nextAction: null, nextActionAt: null }).where(eq(target.id, t.id));
  }
  refresh();
}

/** The next action is done (or not needed). */
export async function clearNextAction(id: string): Promise<void> {
  await db.update(target).set({ nextAction: null, nextActionAt: null }).where(eq(target.id, id));
  refresh();
}

export async function setDoNotContact(id: string, value: boolean): Promise<void> {
  await db.update(target).set(value ? { doNotContact: true, nextAction: null, nextActionAt: null } : { doNotContact: false }).where(eq(target.id, id));
  if (value) await cancelPending(db, id, "Do not contact.", ["first", "followup", "reply"]);
  refresh();
}

/**
 * An answer that came where the app can't see it (LinkedIn, WhatsApp, a call): recorded
 * in the thread with what it said, and the stage follows.
 */
export async function logReply(targetId: string, input: { channel: string; body: string; cls: string; objection: string }): Promise<Result> {
  const channel = z.enum(CHANNELS).parse(input.channel);
  const cls = z.enum(REPLY_CLASSES).parse(input.cls);
  if (!input.body.trim()) return { ok: false, error: "What did they say?" };
  const [t] = await db.select().from(target).where(eq(target.id, targetId));
  if (!t) return { ok: false, error: "Not found." };
  const now = new Date();
  const [m] = await db
    .insert(outreachMessage)
    .values({ campaignId: t.campaignId, targetId, channel, direction: "in", kind: "reply", body: input.body.trim(), status: "received", receivedAt: now, replyClass: cls, objection: input.objection.trim() || null, classifiedBy: "you" })
    .returning({ id: outreachMessage.id });
  await db.insert(outreachEvent).values({ campaignId: t.campaignId, targetId, messageId: m!.id, type: "replied", source: "manual", human: true, note: cls });
  await cancelPending(db, targetId, "They answered.");
  if (stopsContact(cls)) await db.update(target).set({ doNotContact: true }).where(eq(target.id, targetId));
  const after = stageAfterReply(t.stage, cls);
  if (after !== t.stage) await setStage(db, targetId, t.campaignId, t.stage, after, now, "manual");
  refresh();
  return { ok: true };
}
