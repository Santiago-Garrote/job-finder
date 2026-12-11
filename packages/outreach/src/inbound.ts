import type { LlmProvider } from "@jf/core/llm";
import { campaign, contactPoint, outreachEvent, outreachMessage, target, type Channel, type Db, type ReplyClass, type TargetStage } from "@jf/db";
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { classifyReply, ownText } from "./classify.ts";
import { cancelPending, createDraft } from "./pipeline.ts";
import { pickContact, pointsOf } from "./targets.ts";
import { isHuman, stageAfterReply, stopsContact } from "./stages.ts";

export interface InboundMail {
  messageId: string;
  fromAddress: string;
  fromName?: string;
  subject: string;
  text: string;
  receivedAt: Date;
  inReplyTo?: string;
  references?: string[];
  autoSubmitted?: boolean;
}

/** What a reply did, for the notification. */
export interface InboundOutcome {
  targetId: string;
  targetName: string;
  campaignName: string;
  cls: ReplyClass;
  objection: string | null;
  before: TargetStage;
  after: TargetStage;
  /** A reply was written and goes by itself. */
  answered: boolean;
  /** A reply was written but waits for you, and why. */
  waitsForYou: string | null;
  /** Bounced: where it goes next, if anywhere. */
  fallback: string | null;
}

const ids = (s: string) => [...s.matchAll(/<[^<>\s]+@[^<>\s]+>/g)].map((m) => m[0]);

/**
 * Which emails the inbox watcher should hand to outreach, decided from headers alone:
 * replies in one of our threads, and anything from a contact we've written to. Built once
 * per batch.
 */
export async function outreachFilter(db: Db): Promise<(h: { fromAddress: string; inReplyTo?: string }) => boolean> {
  const sent = await db
    .select({ externalId: outreachMessage.externalId })
    .from(outreachMessage)
    .where(and(eq(outreachMessage.direction, "out"), eq(outreachMessage.channel, "email"), inArray(outreachMessage.status, ["sent", "sending"]), isNotNull(outreachMessage.externalId)));
  if (!sent.length) return () => false;
  const ourIds = new Set(sent.map((s) => s.externalId!));
  const contacts = new Set(
    (await db.selectDistinct({ value: contactPoint.value }).from(contactPoint).where(eq(contactPoint.channel, "email"))).map((r) => r.value.toLowerCase()),
  );
  return (h) => (!!h.inReplyTo && ourIds.has(h.inReplyTo)) || contacts.has(h.fromAddress.toLowerCase()) || /^(mailer-daemon|postmaster)@/i.test(h.fromAddress);
}

/** The outbound message an email is about: by thread headers, then (bounces) by an id quoted inside, then by sender. */
async function findOurMessage(db: Db, mail: InboundMail) {
  const candidates = [mail.inReplyTo, ...(mail.references ?? [])].filter((x): x is string => !!x);
  const quoted = /^(mailer-daemon|postmaster)@/i.test(mail.fromAddress) ? ids(mail.text) : [];
  const all = [...new Set([...candidates, ...quoted])];
  if (all.length) {
    const [m] = await db
      .select()
      .from(outreachMessage)
      .where(and(eq(outreachMessage.direction, "out"), inArray(outreachMessage.externalId, all)))
      .orderBy(desc(outreachMessage.sentAt))
      .limit(1);
    if (m) return m;
  }
  // A bounce that quotes the address instead of the id; or a person writing a fresh email.
  const addresses = /^(mailer-daemon|postmaster)@/i.test(mail.fromAddress)
    ? [...new Set((mail.text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []).map((a) => a.toLowerCase()))]
    : [mail.fromAddress.toLowerCase()];
  if (!addresses.length) return null;
  const [m] = await db
    .select({ m: outreachMessage })
    .from(outreachMessage)
    .innerJoin(contactPoint, eq(outreachMessage.contactPointId, contactPoint.id))
    .where(and(eq(outreachMessage.direction, "out"), eq(outreachMessage.status, "sent"), inArray(sql`lower(${contactPoint.value})`, addresses)))
    .orderBy(desc(outreachMessage.sentAt))
    .limit(1);
  return m?.m ?? null;
}

/**
 * An email about an outreach conversation: recorded in the target's thread, classified,
 * and acted on. A bounce marks the address and moves to the next way of reaching them. A
 * no ends the conversation for good. A person's reply cancels pending follow-ups, moves
 * the stage, and gets an answer written (sent by itself when the campaign allows it).
 * Null when it isn't about outreach, or was seen before.
 */
export async function handleInbound(db: Db, llm: LlmProvider | null, mail: InboundMail, opts: { senderName: string; log: (m: string) => void }): Promise<InboundOutcome | null> {
  const ours = await findOurMessage(db, mail);
  if (!ours) return null;
  const [row] = await db.select({ t: target, c: campaign }).from(target).innerJoin(campaign, eq(target.campaignId, campaign.id)).where(eq(target.id, ours.targetId));
  if (!row) return null;
  const { t, c } = row;

  const { cls, objection, by } = await classifyReply(mail, llm);
  const [inbound] = await db
    .insert(outreachMessage)
    .values({
      campaignId: c.id,
      targetId: t.id,
      contactPointId: ours.contactPointId,
      channel: "email",
      direction: "in",
      kind: "reply",
      subject: mail.subject,
      body: ownText(mail.text) || mail.text.slice(0, 5000),
      status: "received",
      idempotencyKey: `in:${mail.messageId}`,
      externalId: mail.messageId,
      inReplyTo: mail.inReplyTo ?? null,
      fromAddress: mail.fromAddress,
      receivedAt: mail.receivedAt,
      replyClass: cls,
      objection,
      classifiedBy: by,
    })
    .onConflictDoNothing()
    .returning({ id: outreachMessage.id });
  if (!inbound) return null;

  const outcome: InboundOutcome = {
    targetId: t.id,
    targetName: t.name,
    campaignName: c.name,
    cls,
    objection,
    before: t.stage,
    after: t.stage,
    answered: false,
    waitsForYou: null,
    fallback: null,
  };
  const raw = { from: mail.fromAddress, subject: mail.subject, messageId: mail.messageId, inReplyTo: mail.inReplyTo ?? null };

  if (cls === "bounce") {
    if (ours.contactPointId) await db.update(contactPoint).set({ status: "bounced" }).where(eq(contactPoint.id, ours.contactPointId));
    await db.insert(outreachEvent).values({ campaignId: c.id, targetId: t.id, messageId: ours.id, type: "bounced", at: mail.receivedAt, source: "email", raw, human: false });
    outcome.fallback = await fallBack(db, ours, t, c);
    opts.log(`  outreach: ${t.name}: bounced${outcome.fallback ? `, trying ${outcome.fallback}` : ", no other way to reach them"}`);
    return outcome;
  }

  return { ...outcome, ...(await afterReply(db, llm, { t, c, inboundId: inbound.id, cls, objection, at: mail.receivedAt, source: "email", raw }, opts)) };
}

/**
 * What a reply does, whatever channel it came on: recorded as an event; from a person, it
 * cancels pending follow-ups, moves the stage, ends contact on a no, and gets an answer
 * written (on the channel it came from) that goes by itself when the campaign allows it.
 */
export async function afterReply(
  db: Db,
  llm: LlmProvider | null,
  r: {
    t: typeof target.$inferSelect;
    c: typeof campaign.$inferSelect;
    inboundId: string;
    cls: ReplyClass;
    objection: string | null;
    at: Date;
    source: "email" | "whatsapp" | "linkedin";
    raw: unknown;
    /** Answer on this channel (the one they wrote on). */
    channel?: Channel;
  },
  opts: { senderName: string; log: (m: string) => void },
): Promise<Pick<InboundOutcome, "after" | "answered" | "waitsForYou">> {
  const { t, c, cls, objection } = r;
  await db.insert(outreachEvent).values({
    campaignId: c.id,
    targetId: t.id,
    messageId: r.inboundId,
    type: "replied",
    at: r.at,
    source: r.source,
    human: isHuman(cls),
    note: `${cls}${objection ? `: ${objection}` : ""}`,
    raw: r.raw,
  });
  const out = { after: t.stage, answered: false, waitsForYou: null as string | null };
  if (!isHuman(cls)) return out;

  await cancelPending(db, t.id, "They answered.");
  const after = stageAfterReply(t.stage, cls);
  out.after = after;
  if (stopsContact(cls)) {
    await cancelPending(db, t.id, "They said no.", ["first", "followup", "reply"]);
    await db.update(target).set({ doNotContact: true, nextAction: null, nextActionAt: null }).where(eq(target.id, t.id));
    if (cls === "opt_out") await db.insert(outreachEvent).values({ campaignId: c.id, targetId: t.id, messageId: r.inboundId, type: "opted_out", at: r.at, source: r.source });
  }
  if (after !== t.stage) await setStage(db, t.id, c.id, t.stage, after, r.at, r.source);

  if (!stopsContact(cls) && llm) {
    const draft = await createDraft(db, llm, {
      campaign: c,
      target: { ...t, stage: after },
      kind: "reply",
      step: 0,
      idempotencyKey: `${t.id}:reply:${r.inboundId}`,
      senderName: opts.senderName,
      holdForYou: cls === "other" ? "It isn't clear what they mean." : undefined,
      channel: r.channel,
    }).catch((e) => {
      opts.log(`  outreach: couldn't write the answer to ${t.name}: ${e instanceof Error ? e.message : e}`);
      return null;
    });
    out.answered = draft?.status === "approved";
    out.waitsForYou = draft?.status === "draft" ? draft.waitsBecause : draft ? null : "The answer couldn't be written; write it yourself.";
  } else if (!stopsContact(cls)) {
    out.waitsForYou = "There's no AI set up to write the answer.";
  }
  opts.log(`  outreach: ${t.name} answered on ${r.source} (${cls})${after !== t.stage ? `, ${t.stage} → ${after}` : ""}`);
  return out;
}

/** Moves a target to a stage (yours or a reply's), recorded as an event. */
export async function setStage(db: Db, targetId: string, campaignId: string, from: TargetStage, to: TargetStage, at = new Date(), source: "email" | "whatsapp" | "linkedin" | "manual" = "email") {
  await db.update(target).set({ stage: to, stageAt: at }).where(eq(target.id, targetId));
  await db
    .insert(outreachEvent)
    .values({ campaignId, targetId, type: "stage", note: `${from} → ${to}`, at, source, notifiedAt: source === "manual" ? at : null });
}

/** After a bounce: the same message to the next way of reaching them, if there's one. */
async function fallBack(db: Db, bounced: typeof outreachMessage.$inferSelect, t: typeof target.$inferSelect, c: typeof campaign.$inferSelect): Promise<string | null> {
  if (bounced.kind !== "first" || t.doNotContact) return null;
  const next = pickContact(await pointsOf(db, t.id), c.channels, { exclude: bounced.contactPointId ? [bounced.contactPointId] : [] });
  if (!next) {
    await db.update(target).set({ nextAction: "Their address bounced: find another way to reach them", nextActionAt: new Date() }).where(eq(target.id, t.id));
    return null;
  }
  const settings = c.channels[next.channel]!;
  const auto = settings.mode === "auto" && next.status === "verified";
  await db
    .insert(outreachMessage)
    .values({
      campaignId: c.id,
      targetId: t.id,
      contactPointId: next.id,
      channel: next.channel,
      direction: "out",
      kind: "first",
      subject: next.channel === "email" ? bounced.subject : null,
      body: bounced.body,
      status: auto ? "approved" : "draft",
      approvedBy: auto ? "auto" : null,
      idempotencyKey: `${bounced.idempotencyKey}:to:${next.id}`,
    })
    .onConflictDoNothing();
  if (!auto) await db.update(target).set({ nextAction: `Their address bounced: approve the message to ${next.value}`, nextActionAt: new Date() }).where(eq(target.id, t.id));
  return `${next.channel} (${next.value})`;
}
