/**
 * The whole loop against a real database: draft → approve → send (and an interrupted
 * send) → reply → stage, follow-ups, opt-out, bounce fallback. Runs only with
 * TEST_DATABASE_URL pointing at a throwaway, migrated database (it empties the outreach
 * tables): `createdb -p 5433 -h localhost -U jobfinder jobfinder_test`, then
 * `DATABASE_URL=… pnpm db:migrate` and `TEST_DATABASE_URL=… pnpm --filter @jf/outreach test`.
 */
import type { LlmProvider } from "@jf/core/llm";
import { campaign, contactPoint, createDb, outreachEvent, outreachMessage, target, type Db } from "@jf/db";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { handleInbound } from "./inbound.ts";
import { draftFirsts, planFollowUps } from "./pipeline.ts";
import { recoverInterrupted, sendNext, type ChannelSender, type OutgoingMessage } from "./send.ts";
import { importTargets } from "./targets.ts";

const url = process.env.TEST_DATABASE_URL;

/** Answers by what's asked: a clean first message, follow-up or reply; the reply class from the prompt. */
function fakeLlm(): LlmProvider {
  return {
    name: "fake",
    model: "fake",
    async generateObject(req) {
      const p = req.prompt;
      let object: unknown;
      if (req.schemaName === "reply_class") {
        object = /tell me more|sounds good/i.test(p) ? { cls: "interested", objection: null } : /built our own/i.test(p) ? { cls: "not_interested", objection: "built their own with AI" } : { cls: "question", objection: null };
      } else if (/follow-up/.test(p)) {
        object = { subject: "", body: "Hi Laura, a shorter note about Tablero. If it's not for you, tell me and I'll stop writing.", needsYou: null };
      } else if (/answers their last message/.test(p)) {
        object = { subject: "", body: "Great to hear. Tablero costs 49 USD per month. Want a 15 minute call this week?", needsYou: null };
      } else {
        object = { subject: "Tablero for Acme Dental", body: "Hi Laura,\n\nI built Tablero, a dashboard for clinics like Acme Dental. Would a 15 minute call next week work?", needsYou: null };
      }
      return { object, provider: "fake", model: "fake", usage: {} };
    },
  } as LlmProvider;
}

function fakeSender() {
  const sent: OutgoingMessage[] = [];
  let n = 0;
  let failNext = false;
  const inSent = new Set<string>();
  const s: ChannelSender & { sent: OutgoingMessage[]; failOnce(): void } = {
    sent,
    failOnce: () => (failNext = true),
    newId: () => `<m${++n}@test>`,
    async send(m) {
      // A failure after the server took it: it's in Sent, but we were told it failed.
      if (failNext) {
        failNext = false;
        inSent.add(m.externalId);
        throw new Error("connection reset");
      }
      inSent.add(m.externalId);
      sent.push(m);
    },
    wasSent: async (id) => inSent.has(id),
  };
  return s;
}

const log = () => {};
const weekday10 = new Date(2026, 11, 10, 10, 0); // Thursday

describe.skipIf(!url)("outreach pipeline (database)", () => {
  let db: Db;
  let cid: string;

  beforeEach(async () => {
    db ??= createDb(url);
    await db.delete(campaign);
    const [c] = await db
      .insert(campaign)
      .values({
        name: "Tablero",
        kind: "sales",
        goal: "Sell Tablero, a dashboard for clinics",
        yes: "A call",
        facts: "Tablero is a dashboard for clinics. Price: 49 USD per month.",
        dryRun: false,
        autoReply: true,
        channels: { email: { mode: "auto", dailyCap: 10, gapMinutes: 0 }, linkedin: { mode: "draft", dailyCap: 5, gapMinutes: 0 } },
        followUp: { days: [4, 9] },
      })
      .returning();
    cid = c!.id;
    await importTargets(db, cid, [{ name: "Acme Dental", website: "acme.com", email: "laura@acme.com", person: "Laura", linkedin: "https://linkedin.com/in/laura", notes: "3 clinics in Rosario" }], "test");
    await db.update(target).set({ verifiedAt: weekday10 });
  });
  afterAll(async () => {
    await db?.delete(campaign);
    await db?.$client.end();
  });

  it("only drafts for approval while the contact is unverified", async () => {
    expect(await draftFirsts(db, fakeLlm(), { senderName: "Santi", log, now: weekday10 })).toBe(1);
    const [m] = await db.select().from(outreachMessage);
    expect(m).toMatchObject({ status: "draft", channel: "email", kind: "first" });
    // Never written twice.
    expect(await draftFirsts(db, fakeLlm(), { senderName: "Santi", log, now: weekday10 })).toBe(0);
  });

  it("sends, recovers an interrupted send without sending twice, answers, follows up and stops", async () => {
    await db.update(contactPoint).set({ status: "verified" });
    await draftFirsts(db, fakeLlm(), { senderName: "Santi", log, now: weekday10 });
    const [first] = await db.select().from(outreachMessage);
    expect(first!.status).toBe("approved");

    const sender = fakeSender();
    sender.failOnce();
    expect(await sendNext(db, { senders: { email: sender }, senderName: "Santi", log, now: weekday10 })).toBe(true);
    expect((await db.select().from(outreachMessage))[0]!.status).toBe("sending");
    // It reached Sent before failing: recovery marks it sent instead of sending again.
    await recoverInterrupted(db, { senders: { email: sender }, log, now: new Date(weekday10.getTime() + 20 * 60_000) });
    const [afterRecovery] = await db.select().from(outreachMessage);
    expect(afterRecovery!.status).toBe("sent");
    expect(sender.sent).toHaveLength(0);
    const [t1] = await db.select().from(target);
    expect(t1!.stage).toBe("contacted");

    // Follow-up 1 after 4 days, not before.
    await db.update(outreachMessage).set({ sentAt: weekday10 });
    expect(await planFollowUps(db, fakeLlm(), { senderName: "Santi", log, now: new Date(weekday10.getTime() + 2 * 86_400_000) })).toBe(0);
    expect(await planFollowUps(db, fakeLlm(), { senderName: "Santi", log, now: new Date(weekday10.getTime() + 4 * 86_400_000 + 1000) })).toBe(1);
    const [fu] = await db.select().from(outreachMessage).where(eq(outreachMessage.kind, "followup"));
    expect(fu).toMatchObject({ status: "approved", step: 1, issues: [] });

    // They answer before it goes: the follow-up is cancelled, the stage moves, a reply goes by itself.
    const out = await handleInbound(
      db,
      fakeLlm(),
      { messageId: "<r1@acme.com>", fromAddress: "laura@acme.com", subject: "Re: Tablero for Acme Dental", text: "Sounds good, tell me more", receivedAt: new Date(weekday10.getTime() + 5 * 86_400_000), inReplyTo: afterRecovery!.externalId! },
      { senderName: "Santi", log },
    );
    expect(out).toMatchObject({ cls: "interested", before: "contacted", after: "engaged", answered: true });
    expect((await db.select().from(outreachMessage).where(eq(outreachMessage.id, fu!.id)))[0]!.status).toBe("cancelled");
    const stageEvents = await db.select().from(outreachEvent).where(and(eq(outreachEvent.type, "stage"), eq(outreachEvent.note, "contacted → engaged")));
    expect(stageEvents).toHaveLength(1);
    expect(stageEvents[0]!.notifiedAt).toBeNull();

    // The same email again changes nothing.
    expect(await handleInbound(db, fakeLlm(), { messageId: "<r1@acme.com>", fromAddress: "laura@acme.com", subject: "Re", text: "Sounds good", receivedAt: new Date(), inReplyTo: afterRecovery!.externalId! }, { senderName: "Santi", log })).toBeNull();

    // The reply is sent threaded under the first email.
    const later = new Date(weekday10.getTime() + 5 * 86_400_000 + 3_600_000);
    await sendNext(db, { senders: { email: sender }, senderName: "Santi", log, now: later });
    expect(sender.sent.at(-1)).toMatchObject({ to: "laura@acme.com", subject: "Re: Tablero for Acme Dental", inReplyTo: "<r1@acme.com>" });
    expect(sender.sent.at(-1)!.references).toEqual([afterRecovery!.externalId, "<r1@acme.com>"]);

    // A no ends it: lost, never contacted again.
    const no = await handleInbound(
      db,
      fakeLlm(),
      { messageId: "<r2@acme.com>", fromAddress: "laura@acme.com", subject: "Re: Tablero", text: "Thanks, but we built our own with AI.", receivedAt: new Date(later.getTime() + 86_400_000) },
      { senderName: "Santi", log },
    );
    expect(no).toMatchObject({ cls: "not_interested", after: "lost", objection: "built their own with AI" });
    const [t2] = await db.select().from(target);
    expect(t2).toMatchObject({ stage: "lost", doNotContact: true });
  });

  it("falls back to the next channel when an address bounces", async () => {
    await db.update(contactPoint).set({ status: "verified" });
    await draftFirsts(db, fakeLlm(), { senderName: "Santi", log, now: weekday10 });
    const sender = fakeSender();
    await sendNext(db, { senders: { email: sender }, senderName: "Santi", log, now: weekday10 });
    const out = await handleInbound(
      db,
      null,
      { messageId: "<b1@google.com>", fromAddress: "mailer-daemon@googlemail.com", subject: "Delivery Status Notification (Failure)", text: `Address not found: laura@acme.com\nMessage-ID: ${sender.sent[0]!.externalId}`, receivedAt: new Date() },
      { senderName: "Santi", log },
    );
    expect(out).toMatchObject({ cls: "bounce" });
    expect(out!.fallback).toContain("linkedin");
    const [email] = await db.select().from(contactPoint).where(eq(contactPoint.channel, "email"));
    expect(email!.status).toBe("bounced");
    // LinkedIn is a draft channel here: the same message waits for you to send it there.
    const [li] = await db.select().from(outreachMessage).where(eq(outreachMessage.channel, "linkedin"));
    expect(li).toMatchObject({ status: "draft", kind: "first" });
  });

  it("respects the send window and the daily cap", async () => {
    await db.update(contactPoint).set({ status: "verified" });
    await db.update(campaign).set({ channels: { email: { mode: "auto", dailyCap: 0, gapMinutes: 0 } } });
    await draftFirsts(db, fakeLlm(), { senderName: "Santi", log, now: weekday10 });
    const sender = fakeSender();
    expect(await sendNext(db, { senders: { email: sender }, senderName: "Santi", log, now: weekday10 })).toBe(false);
    await db.update(campaign).set({ channels: { email: { mode: "auto", dailyCap: 5, gapMinutes: 0 } } });
    expect(await sendNext(db, { senders: { email: sender }, senderName: "Santi", log, now: new Date(2026, 11, 12, 10) })).toBe(false); // Saturday
    expect(await sendNext(db, { senders: { email: sender }, senderName: "Santi", log, now: weekday10 })).toBe(true);
    expect(sender.sent).toHaveLength(1);
  });
});

describe.skipIf(!url)("whatsapp (database)", () => {
  let db: Db;
  let tid: string;
  const base = { name: "Sol", type: "chat", ack: null };
  beforeEach(async () => {
    db ??= createDb(url);
    await db.delete(campaign);
    const [c] = await db
      .insert(campaign)
      .values({ name: "WA", kind: "sales", facts: "Tablero, 49 USD per month.", dryRun: false, channels: { whatsapp: { mode: "draft", dailyCap: 5, gapMinutes: 0 } } })
      .returning();
    await importTargets(db, c!.id, [{ name: "Sol Energía", phone: "WA 11-3173-9239" }], "test");
    const [t] = await db.select().from(target);
    tid = t!.id;
    const [cp] = await db.select().from(contactPoint);
    await db.insert(outreachMessage).values({ campaignId: c!.id, targetId: tid, contactPointId: cp!.id, channel: "whatsapp", direction: "out", kind: "first", body: "draft text", status: "draft", idempotencyKey: `${tid}:first` });
  });
  afterAll(async () => {
    await db?.delete(campaign);
  });

  it("marks the waiting draft sent when you send it from your phone, then takes their reply", async () => {
    const { handleWhatsApp, recordAck } = await import("./whatsapp.ts");
    const mine = { ...base, id: "true_5491131739239@c.us_A1", fromMe: true, phone: "5491131739239", t: 1765400000, body: "what I really sent", ack: 2 };
    expect(await handleWhatsApp(db, null, mine, { live: true, senderName: "Santi", log })).toEqual([{ targetName: "Sol Energía", what: "draft_marked_sent" }]);
    // Seen again (catch-up after a restart): nothing new.
    expect(await handleWhatsApp(db, null, mine, { live: false, senderName: "Santi", log })).toEqual([]);
    const msgs = await db.select().from(outreachMessage);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ status: "sent", body: "what I really sent", externalId: mine.id });
    expect((await db.select().from(target))[0]!.stage).toBe("contacted");

    await recordAck(db, mine.id, 3);
    await recordAck(db, mine.id, 3);
    const acks = await db.select().from(outreachEvent).where(inArray(outreachEvent.type, ["delivered", "opened"]));
    expect(acks.map((e) => e.type).sort()).toEqual(["delivered", "opened"]);

    const theirs = { ...base, id: "false_5491131739239@c.us_B1", fromMe: false, phone: "5491131739239", t: 1765400600, body: "Please remove me from your list." };
    expect(await handleWhatsApp(db, null, theirs, { live: true, senderName: "Santi", log })).toEqual([{ targetName: "Sol Energía", what: "reply" }]);
    const [t] = await db.select().from(target);
    expect(t).toMatchObject({ stage: "lost", doNotContact: true });
  });

  it("ignores numbers that aren't a target's", async () => {
    const { handleWhatsApp } = await import("./whatsapp.ts");
    expect(await handleWhatsApp(db, null, { ...base, id: "x", fromMe: false, phone: "5491100000000", t: 1, body: "hi" }, { live: true, senderName: "Santi", log })).toEqual([]);
    expect(await db.select().from(outreachMessage)).toHaveLength(1);
  });
});

describe.skipIf(!url)("finding targets (database)", () => {
  let db: Db;
  afterAll(async () => {
    await db?.delete(campaign);
  });

  it("adds what the web search found, unverified, skipping who's already there", async () => {
    db ??= createDb(url);
    await db.delete(campaign);
    const [c] = await db.insert(campaign).values({ name: "Find", kind: "sales", goal: "Sell Tablero", targetProfile: "Clinics in Rosario" }).returning();
    await importTargets(db, c!.id, [{ name: "Acme Dental", website: "acme.com" }], "test");
    const asked: { web?: boolean }[] = [];
    const llm = {
      name: "fake",
      model: "fake",
      async generateObject(req: { web?: boolean }) {
        asked.push(req);
        const one = (name: string, website: string, email: string) => ({ name, website, zone: "Rosario", offers: "Dental clinics", why: "Multi-site clinic", fit: 75, email, phone: "341 555-1234", whatsapp: true, contactForm: "", person: "", sources: [`https://${website}/contacto`] });
        return { object: { targets: [one("Acme Dental", "www.acme.com", ""), one("Beta Clinic", "beta-clinic.example", "hola@beta-clinic.example")] }, provider: "fake", model: "fake", usage: {} };
      },
    } as unknown as LlmProvider;
    const { findTargets } = await import("./find.ts");
    const r = await findTargets(db, llm, { campaignId: c!.id, count: 5, log });
    expect(asked[0]!.web).toBe(true);
    expect(r.added.map((a) => a.name)).toEqual(["Beta Clinic"]);
    expect(r.skipped).toEqual([{ name: "Acme Dental", why: "already in the campaign" }]);
    const [t] = await db.select().from(target).where(eq(target.name, "Beta Clinic"));
    expect(t).toMatchObject({ verifiedAt: null, fit: 75, foundVia: "https://beta-clinic.example/contacto" });
    expect(t!.research).toContain("sin verificar");
    const points = await db.select().from(contactPoint).where(eq(contactPoint.targetId, t!.id));
    // .example has no mail servers, so the email is dropped; the WhatsApp number stays, unverified.
    expect(points.map((p) => [p.channel, p.status])).toEqual([["whatsapp", "unverified"]]);
  });
});
