import type { LlmProvider } from "@jf/core/llm";
import { campaign, contactPoint, outreachEvent, outreachMessage, target, type Db } from "@jf/db";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { classifyReply } from "./classify.ts";
import { afterReply } from "./inbound.ts";
import { cancelPending } from "./pipeline.ts";
import { markSent } from "./send.ts";

/** A WhatsApp message as @jf/whatsapp reads it (kept structural, so outreach doesn't depend on the reader). */
export interface WhatsAppMessage {
  id: string;
  fromMe: boolean;
  phone: string;
  name: string | null;
  /** Unix seconds. */
  t: number;
  type: string;
  body: string;
  ack: number | null;
}

export interface WhatsAppOutcome {
  targetName: string;
  what: "reply" | "sent_by_you" | "draft_marked_sent";
}

const last10 = (phone: string) => phone.replace(/\D/g, "").slice(-10);

/** Targets reachable on this number (in any campaign), with that contact point. */
async function targetsFor(db: Db, phone: string) {
  if (last10(phone).length < 8) return [];
  return db
    .select({ t: target, c: campaign, cp: contactPoint.id })
    .from(contactPoint)
    .innerJoin(target, eq(target.id, contactPoint.targetId))
    .innerJoin(campaign, eq(campaign.id, target.campaignId))
    .where(and(eq(contactPoint.channel, "whatsapp"), sql`right(regexp_replace(${contactPoint.value}, '\\D', '', 'g'), 10) = ${last10(phone)}`));
}

/** Every WhatsApp number of every target: the reader catches up on these when it connects. */
export async function whatsappNumbers(db: Db): Promise<string[]> {
  const rows = await db.selectDistinct({ value: contactPoint.value }).from(contactPoint).where(eq(contactPoint.channel, "whatsapp"));
  // Argentine numbers stored without the country code are written as WhatsApp writes them.
  return rows.map((r) => r.value.replace(/\D/g, "")).map((d) => (d.length === 10 ? `549${d}` : d));
}

/**
 * One WhatsApp message with a target's number, the moment it's read (or caught up on
 * after a restart: `live` false, and then nobody is notified about it).
 * - Theirs: in the thread, classified, and acted on like an email reply (stage, stop on a
 *   no, an answer drafted on WhatsApp).
 * - Yours, sent from your phone: a WhatsApp draft waiting for them is marked sent (with
 *   what you really wrote); anything else is recorded as sent. An answer or follow-up
 *   still waiting is cancelled: you already wrote to them.
 * Each message is recorded once. Numbers of no target are ignored and nothing about them is kept.
 */
export async function handleWhatsApp(db: Db, llm: LlmProvider | null, m: WhatsAppMessage, opts: { live: boolean; senderName: string; log: (s: string) => void }): Promise<WhatsAppOutcome[]> {
  const out: WhatsAppOutcome[] = [];
  const at = new Date(m.t * 1000);
  for (const { t, c, cp } of await targetsFor(db, m.phone)) {
    const key = `wa:${t.id}:${m.id}`;
    // By key, or by its WhatsApp id (a draft it marked sent keeps its own key).
    const [seen] = await db
      .select({ id: outreachMessage.id })
      .from(outreachMessage)
      .where(or(eq(outreachMessage.idempotencyKey, key), and(eq(outreachMessage.targetId, t.id), eq(outreachMessage.externalId, m.id))));
    if (seen) continue;

    if (m.fromMe) {
      const [draft] = await db
        .select({ id: outreachMessage.id })
        .from(outreachMessage)
        .where(and(eq(outreachMessage.targetId, t.id), eq(outreachMessage.channel, "whatsapp"), eq(outreachMessage.direction, "out"), inArray(outreachMessage.status, ["draft", "approved", "failed"])))
        .orderBy(desc(outreachMessage.createdAt))
        .limit(1);
      if (draft) {
        // What you actually sent replaces the draft's text; its WhatsApp id keeps it from being recorded again.
        await db.update(outreachMessage).set({ body: m.body, externalId: m.id, approvedBy: "you", contactPointId: cp }).where(eq(outreachMessage.id, draft.id));
        await markSent(db, draft.id, at, "sent by you on WhatsApp");
        await db.update(target).set({ nextAction: null, nextActionAt: null }).where(eq(target.id, t.id));
        out.push({ targetName: t.name, what: "draft_marked_sent" });
      } else {
        const [prior] = await db.select({ kind: outreachMessage.direction }).from(outreachMessage).where(and(eq(outreachMessage.targetId, t.id), inArray(outreachMessage.status, ["sent", "received"]))).orderBy(desc(sql`coalesce(${outreachMessage.sentAt}, ${outreachMessage.receivedAt})`)).limit(1);
        const kind = !prior ? "first" : prior.kind === "in" ? "reply" : "followup";
        const [row] = await db
          .insert(outreachMessage)
          .values({ campaignId: c.id, targetId: t.id, contactPointId: cp, channel: "whatsapp", direction: "out", kind, body: m.body, status: "sent", approvedBy: "you", idempotencyKey: key, externalId: m.id, sentAt: at })
          .onConflictDoNothing()
          .returning({ id: outreachMessage.id });
        if (!row) continue;
        await markSent(db, row.id, at, "sent by you on WhatsApp");
        out.push({ targetName: t.name, what: "sent_by_you" });
      }
      await cancelPending(db, t.id, "You wrote to them yourself on WhatsApp.", ["reply", "followup"]);
      if (m.ack !== null) await recordAck(db, m.id, m.ack, at);
      // You wrote to them: whatever note said to answer them is done.
      await db.update(target).set({ nextAction: null, nextActionAt: null }).where(eq(target.id, t.id));
      opts.log(`  whatsapp: you wrote to ${t.name}`);
      continue;
    }

    const { cls, objection, by } = await classifyReply({ fromAddress: m.phone, fromName: m.name ?? undefined, subject: "", text: m.body }, llm);
    const [inbound] = await db
      .insert(outreachMessage)
      .values({
        campaignId: c.id,
        targetId: t.id,
        contactPointId: cp,
        channel: "whatsapp",
        direction: "in",
        kind: "reply",
        body: m.body,
        status: "received",
        idempotencyKey: key,
        externalId: m.id,
        fromAddress: m.name ? `${m.name} (+${m.phone})` : `+${m.phone}`,
        receivedAt: at,
        replyClass: cls,
        objection,
        classifiedBy: by,
      })
      .onConflictDoNothing()
      .returning({ id: outreachMessage.id });
    if (!inbound) continue;
    // A WhatsApp number that answers works.
    await db.update(contactPoint).set({ status: "verified", verifiedAt: at }).where(and(eq(contactPoint.id, cp), eq(contactPoint.status, "unverified")));
    await afterReply(db, opts.live ? llm : null, { t, c, inboundId: inbound.id, cls, objection, at, source: "whatsapp", raw: { id: m.id, type: m.type, phone: m.phone }, channel: "whatsapp" }, opts);
    if (!opts.live) {
      // Caught up on, not news: no notification, and the answer is up to you (look at the thread).
      await db.update(outreachEvent).set({ notifiedAt: new Date() }).where(and(eq(outreachEvent.targetId, t.id), isNull(outreachEvent.notifiedAt)));
      // Read again: this very reply may have ended it (a no).
      const [now] = await db.select({ doNotContact: target.doNotContact }).from(target).where(eq(target.id, t.id));
      if (!now?.doNotContact) await db.update(target).set({ nextAction: "Te escribieron por WhatsApp: fijate si falta contestar", nextActionAt: new Date() }).where(eq(target.id, t.id));
    }
    out.push({ targetName: t.name, what: "reply" });
  }
  return out;
}

/**
 * Delivered and read for a WhatsApp message of yours, once each. Read receipts only show
 * for people who keep them on: no read is "unknown", never "ignored". Never mentioned to them.
 */
export async function recordAck(db: Db, waId: string, ack: number, at = new Date()): Promise<void> {
  const msgs = await db.select({ id: outreachMessage.id, campaignId: outreachMessage.campaignId, targetId: outreachMessage.targetId }).from(outreachMessage).where(and(eq(outreachMessage.externalId, waId), eq(outreachMessage.channel, "whatsapp"), eq(outreachMessage.direction, "out")));
  for (const m of msgs) {
    const types = [...(ack >= 2 ? (["delivered"] as const) : []), ...(ack >= 3 ? (["opened"] as const) : [])];
    for (const type of types) {
      const [has] = await db.select({ id: outreachEvent.id }).from(outreachEvent).where(and(eq(outreachEvent.messageId, m.id), eq(outreachEvent.type, type)));
      if (has) continue;
      await db.insert(outreachEvent).values({ campaignId: m.campaignId, targetId: m.targetId, messageId: m.id, type, at, source: "whatsapp", human: type === "opened" ? true : null, note: type === "opened" ? "read receipt" : null, notifiedAt: at });
    }
  }
}
