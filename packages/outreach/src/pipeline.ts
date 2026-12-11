import type { LlmProvider } from "@jf/core/llm";
import { campaign, contactPoint, material, outreachEvent, outreachMessage, target, type Channel, type Db } from "@jf/db";
import { and, asc, eq, gt, inArray, isNotNull, ne, notExists, sql } from "drizzle-orm";
import { lastSent, nextSendSlot } from "./send.ts";
import { pickContact, pointsOf } from "./targets.ts";
import { writeMessage, type ThreadLine } from "./write.ts";

type Campaign = typeof campaign.$inferSelect;
type Target = typeof target.$inferSelect;

export interface DraftRequest {
  campaign: Campaign;
  target: Target;
  kind: "first" | "followup" | "reply";
  step: number;
  /** Never written twice: `<target>:first`, `<target>:followup:<n>`, `<target>:reply:<inbound id>`. */
  idempotencyKey: string;
  senderName: string;
  /** A reply that must wait for you whatever the campaign allows (the AI isn't sure what they meant). */
  holdForYou?: string;
  /** Use this channel when the target has a working point on it (a reply goes where they wrote). */
  channel?: Channel;
  now?: Date;
}

export interface DraftResult {
  id: string;
  /** approved = it goes by itself; draft = it waits for you. */
  status: "draft" | "approved";
  /** Why it waits for you, when it does. */
  waitsBecause: string | null;
}

/** Everything said so far with a target, oldest first. */
export async function threadOf(db: Db, targetId: string): Promise<ThreadLine[]> {
  const rows = await db
    .select()
    .from(outreachMessage)
    .where(and(eq(outreachMessage.targetId, targetId), inArray(outreachMessage.status, ["sent", "received"])))
    .orderBy(asc(sql`coalesce(${outreachMessage.sentAt}, ${outreachMessage.receivedAt}, ${outreachMessage.createdAt})`));
  return rows.map((r) => ({ direction: r.direction, at: r.sentAt ?? r.receivedAt ?? r.createdAt, subject: r.subject, body: r.body }));
}

/**
 * Write one message for a target and decide whether it may go by itself: only on an auto
 * channel, to a contact point you verified, with a clean truth check, and (for replies)
 * when the campaign answers replies and the AI didn't need you for this one. Otherwise
 * it's a draft waiting for you. Returns null when it was written before, or there's no
 * way to reach them.
 */
export async function createDraft(db: Db, llm: LlmProvider, req: DraftRequest): Promise<DraftResult | null> {
  const { campaign: c, target: t } = req;
  const now = req.now ?? new Date();
  const [exists] = await db.select({ id: outreachMessage.id }).from(outreachMessage).where(eq(outreachMessage.idempotencyKey, req.idempotencyKey));
  if (exists) return null;

  const points = await pointsOf(db, t.id);
  const point = (req.channel && pickContact(points.filter((x) => x.channel === req.channel), c.channels)) || pickContact(points, c.channels);
  if (!point) {
    await db.update(target).set({ nextAction: "Add a way to reach them (an email, a LinkedIn profile…)", nextActionAt: now }).where(eq(target.id, t.id));
    return null;
  }
  const settings = c.channels[point.channel]!;
  const materials = await db.select({ label: material.label, url: material.url, kind: material.kind }).from(material).where(eq(material.targetId, t.id));
  const written = await writeMessage(llm, {
    campaign: c,
    target: t,
    person: point.person,
    role: null,
    channel: point.channel,
    materials,
    thread: await threadOf(db, t.id),
    kind: req.kind,
    step: req.step,
    senderName: req.senderName,
  });

  const waitsBecause =
    settings.mode !== "auto"
      ? settings.mode === "draft"
        ? `${point.channel} messages are sent by you in this campaign.`
        : "This campaign asks you to approve each message."
      : point.status !== "verified"
        ? `The ${point.channel} contact (${point.value}) isn't verified yet.`
        : written.issues.length
          ? "The truth check found problems it couldn't fix."
          : req.kind === "reply" && !c.autoReply
            ? "This campaign doesn't answer replies by itself."
            : req.kind === "reply" && (req.holdForYou ?? written.needsYou)
              ? (req.holdForYou ?? written.needsYou)!
              : null;
  const status = waitsBecause ? "draft" : "approved";
  // A reply waits a little, like a person would; first messages and follow-ups wait for the campaign's hours.
  const sendAfter = req.kind === "reply" ? new Date(now.getTime() + (10 + Math.random() * 30) * 60_000) : nextSendSlot(now, c.sendWindow);

  const [row] = await db
    .insert(outreachMessage)
    .values({
      campaignId: c.id,
      targetId: t.id,
      contactPointId: point.id,
      channel: point.channel,
      direction: "out",
      kind: req.kind,
      step: req.step,
      subject: written.subject,
      body: written.body,
      status,
      approvedBy: status === "approved" ? "auto" : null,
      issues: written.issues,
      idempotencyKey: req.idempotencyKey,
      sendAfter: status === "approved" ? sendAfter : null,
      error: waitsBecause && req.kind === "reply" ? waitsBecause : null,
    })
    .onConflictDoNothing()
    .returning({ id: outreachMessage.id });
  if (!row) return null;
  await db.insert(outreachEvent).values({ campaignId: c.id, targetId: t.id, messageId: row.id, type: status === "approved" ? "approved" : "drafted", note: waitsBecause });
  await db
    .update(target)
    .set(
      status === "draft"
        ? { nextAction: req.kind === "reply" ? `Answer them: ${waitsBecause}` : point.channel === "email" || settings.mode !== "draft" ? "Approve the draft" : `Send the ${point.channel} message yourself`, nextActionAt: now }
        : { nextAction: null, nextActionAt: null },
    )
    .where(eq(target.id, t.id));
  return { id: row.id, status, waitsBecause };
}

/**
 * First messages for verified targets nobody has written to yet, a few per call (each
 * is an AI call).
 */
export async function draftFirsts(db: Db, llm: LlmProvider, opts: { senderName: string; now?: Date; limit?: number; log: (m: string) => void }): Promise<number> {
  const rows = await db
    .select({ t: target, c: campaign })
    .from(target)
    .innerJoin(campaign, eq(target.campaignId, campaign.id))
    .where(
      and(
        eq(target.stage, "new"),
        eq(target.doNotContact, false),
        isNotNull(target.verifiedAt),
        eq(campaign.paused, false),
        ne(campaign.kind, "job_search"),
        notExists(db.select({ one: sql`1` }).from(outreachMessage).where(and(eq(outreachMessage.targetId, target.id), eq(outreachMessage.kind, "first")))),
        // A target with nowhere to send isn't tried again every tick.
        sql`exists (select 1 from ${contactPoint} where ${contactPoint.targetId} = "target"."id" and ${contactPoint.status} in ('verified', 'unverified'))`,
      ),
    )
    .orderBy(sql`${target.fit} desc nulls last`, asc(target.createdAt))
    .limit(opts.limit ?? 3);
  let n = 0;
  for (const { t, c } of rows) {
    const r = await createDraft(db, llm, { campaign: c, target: t, kind: "first", step: 0, idempotencyKey: `${t.id}:first`, senderName: opts.senderName, now: opts.now });
    if (!r) continue;
    n++;
    opts.log(`  outreach: first message for ${t.name} ${r.status === "approved" ? "written, it goes by itself" : `written, waits for you (${r.waitsBecause})`}`);
  }
  return n;
}

/**
 * Follow-ups for targets that haven't answered: the next one in the campaign's policy once
 * its days have passed since the last message, until the policy runs out. A person's
 * reply (anything but an auto-reply or a bounce) stops them for good.
 */
export async function planFollowUps(db: Db, llm: LlmProvider, opts: { senderName: string; now?: Date; limit?: number; log: (m: string) => void }): Promise<number> {
  const now = opts.now ?? new Date();
  const rows = await db
    .select({ t: target, c: campaign })
    .from(target)
    .innerJoin(campaign, eq(target.campaignId, campaign.id))
    .where(
      and(
        eq(target.stage, "contacted"),
        eq(target.doNotContact, false),
        eq(campaign.paused, false),
        ne(campaign.kind, "job_search"),
        // Nothing of ours waiting to go.
        notExists(
          db
            .select({ one: sql`1` })
            .from(outreachMessage)
            .where(and(eq(outreachMessage.targetId, target.id), eq(outreachMessage.direction, "out"), inArray(outreachMessage.status, ["draft", "approved", "sending"]))),
        ),
      ),
    );
  let n = 0;
  for (const { t, c } of rows) {
    if (n >= (opts.limit ?? 3)) break;
    const last = await lastSent(db, t.id);
    if (!last?.sentAt) continue;
    if (await answeredSince(db, t.id, last.sentAt)) continue;
    const [{ done }] = (await db
      .select({ done: sql<number>`count(*)`.mapWith(Number) })
      .from(outreachMessage)
      .where(and(eq(outreachMessage.targetId, t.id), eq(outreachMessage.kind, "followup"), gt(outreachMessage.step, 0), ne(outreachMessage.status, "cancelled")))) as [{ done: number }];
    // Numbered follow-ups only: messages you sent by hand (step 0) aren't the policy's.
    const step = done + 1;
    const days = c.followUp.days[step - 1];
    if (days === undefined) continue;
    if (now.getTime() < last.sentAt.getTime() + days * 86_400_000) continue;
    const r = await createDraft(db, llm, { campaign: c, target: t, kind: "followup", step, idempotencyKey: `${t.id}:followup:${step}`, senderName: opts.senderName, now });
    if (!r) continue;
    n++;
    opts.log(`  outreach: follow-up ${step} for ${t.name} ${r.status === "approved" ? "written, it goes by itself" : "written, waits for you"}`);
  }
  return n;
}

/** A person answered after `since` (auto-replies and bounces don't count). */
async function answeredSince(db: Db, targetId: string, since: Date): Promise<boolean> {
  const [row] = await db
    .select({ id: outreachMessage.id })
    .from(outreachMessage)
    .where(
      and(
        eq(outreachMessage.targetId, targetId),
        eq(outreachMessage.direction, "in"),
        gt(outreachMessage.receivedAt, since),
        sql`coalesce(${outreachMessage.replyClass}, 'other') not in ('automatic', 'bounce')`,
      ),
    )
    .limit(1);
  return !!row;
}

/** Drafts and queued follow-ups (or everything pending) for a target: they answered, or said stop. */
export async function cancelPending(db: Db, targetId: string, why: string, kinds: ("first" | "followup" | "reply")[] = ["followup"]) {
  await db
    .update(outreachMessage)
    .set({ status: "cancelled", error: why })
    .where(
      and(
        eq(outreachMessage.targetId, targetId),
        eq(outreachMessage.direction, "out"),
        inArray(outreachMessage.status, ["draft", "approved"]),
        inArray(outreachMessage.kind, kinds),
      ),
    );
}
