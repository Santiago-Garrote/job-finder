import { campaign, contactPoint, outreachEvent, outreachMessage, target, type Channel, type Db, type SendWindow } from "@jf/db";
import { isInSent, mailCredentials, newMessageId, sendMail } from "@jf/mail";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { signatureOf } from "./write.ts";

/** Inside the campaign's sending hours (this machine's time zone). */
export function inWindow(d: Date, w: SendWindow): boolean {
  const day = d.getDay();
  if (w.weekdaysOnly && (day === 0 || day === 6)) return false;
  return d.getHours() >= w.fromHour && d.getHours() < w.toHour;
}

/** The first moment at or after `d` inside the window. */
export function nextSendSlot(d: Date, w: SendWindow): Date {
  if (inWindow(d, w)) return d;
  const next = new Date(d);
  if (d.getHours() >= w.fromHour) next.setDate(next.getDate() + 1);
  next.setHours(w.fromHour, 0, 0, 0);
  while (w.weekdaysOnly && (next.getDay() === 0 || next.getDay() === 6)) next.setDate(next.getDate() + 1);
  return next;
}

/** What a channel needs to send one message. */
export interface OutgoingMessage {
  to: string;
  subject: string;
  body: string;
  fromName: string;
  /** Ours, set before sending (email). */
  externalId: string;
  inReplyTo?: string;
  references?: string[];
}

/**
 * A channel that can send by itself. `wasSent` says whether a message whose send was
 * interrupted went out anyway: true, false, or null when it can't be told.
 */
export interface ChannelSender {
  /** An id to set before sending, so the message can be found again (email: a Message-ID). */
  newId(): string;
  send(m: OutgoingMessage): Promise<void>;
  wasSent(externalId: string): Promise<boolean | null>;
}

export const emailSender: ChannelSender = {
  newId: () => newMessageId(mailCredentials()?.user ?? "outreach@job-finder.local"),
  async send(m) {
    await sendMail({ to: m.to, subject: m.subject, text: m.body, fromName: m.fromName, messageId: m.externalId, inReplyTo: m.inReplyTo, references: m.references });
  },
  wasSent: (id) => isInSent(id),
};

export type Senders = Partial<Record<Channel, ChannelSender>>;

export interface SendDeps {
  senders: Senders;
  senderName: string;
  log: (m: string) => void;
  now?: Date;
}

const MAX_ATTEMPTS = 3;

/** A stable 0–1 per message, so its random extra gap doesn't change between ticks. */
const jitter = (id: string) => (parseInt(id.replace(/-/g, "").slice(0, 8), 16) % 1000) / 1000;

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/**
 * Sends interrupted halfway (the worker stopped, the connection dropped): each is looked
 * for where it would have gone before anything else happens to it. Found = sent; not
 * found = it goes again later; can't tell = failed, for you to check. Nobody gets the
 * same message twice. Single worker: anything still "sending" at the start of a tick was
 * interrupted.
 */
export async function recoverInterrupted(db: Db, deps: Pick<SendDeps, "senders" | "log" | "now">): Promise<void> {
  const now = deps.now ?? new Date();
  const stuck = await db
    .select()
    .from(outreachMessage)
    .where(and(eq(outreachMessage.status, "sending"), or(isNull(outreachMessage.sendAfter), lte(outreachMessage.sendAfter, now))));
  for (const m of stuck) {
    const sender = deps.senders[m.channel];
    const sent = sender && m.externalId ? await sender.wasSent(m.externalId) : null;
    if (sent) {
      await markSent(db, m.id, now, "found in Sent after an interrupted send");
      deps.log(`  outreach: a send that was interrupted had gone out; marked sent`);
    } else if (sent === false && m.attempts < MAX_ATTEMPTS) {
      await db.update(outreachMessage).set({ status: "approved", sendAfter: new Date(now.getTime() + 30 * 60_000 * m.attempts) }).where(eq(outreachMessage.id, m.id));
    } else {
      const error =
        sent === false
          ? `It failed ${m.attempts} times: ${m.error ?? "unknown error"}`
          : "Interrupted while sending, and it couldn't be checked whether it went out. Look in your Sent folder, then mark it sent or send it again.";
      await db.update(outreachMessage).set({ status: "failed", error }).where(eq(outreachMessage.id, m.id));
      await db.insert(outreachEvent).values({ campaignId: m.campaignId, targetId: m.targetId, messageId: m.id, type: "failed", note: error });
    }
  }
}

/**
 * Send the next approved message that's due, if any (one per call: sends are paced). It
 * has to be on a channel this campaign sends on by itself, inside the campaign's hours,
 * under the channel's daily cap and past its gap, to someone who hasn't said stop. In a
 * dry-run campaign it's recorded as a dry run instead.
 */
export async function sendNext(db: Db, deps: SendDeps): Promise<boolean> {
  const now = deps.now ?? new Date();
  const due = await db
    .select({ m: outreachMessage, c: campaign, t: target, to: contactPoint.value })
    .from(outreachMessage)
    .innerJoin(campaign, eq(outreachMessage.campaignId, campaign.id))
    .innerJoin(target, eq(outreachMessage.targetId, target.id))
    .leftJoin(contactPoint, eq(outreachMessage.contactPointId, contactPoint.id))
    .where(
      and(
        eq(outreachMessage.status, "approved"),
        eq(outreachMessage.direction, "out"),
        eq(campaign.paused, false),
        or(isNull(outreachMessage.sendAfter), lte(outreachMessage.sendAfter, now)),
      ),
    )
    .orderBy(asc(outreachMessage.createdAt))
    .limit(50);

  for (const { m, c, t, to } of due) {
    if (t.doNotContact) {
      await db.update(outreachMessage).set({ status: "cancelled", error: "They asked not to be contacted." }).where(eq(outreachMessage.id, m.id));
      continue;
    }
    const settings = c.channels[m.channel];
    const sender = deps.senders[m.channel];
    // Draft channels are sent by you; a channel without a sender can't go by itself yet.
    if (!settings || settings.mode === "draft" || !sender || !to) continue;
    if (!inWindow(now, c.sendWindow)) continue;

    const sentToday = await db
      .select({ n: sql<number>`count(*)`.mapWith(Number), last: sql<Date | null>`max(${outreachMessage.sentAt})` })
      .from(outreachMessage)
      .where(
        and(
          eq(outreachMessage.campaignId, c.id),
          eq(outreachMessage.channel, m.channel),
          inArray(outreachMessage.status, ["sent", "dry_run"]),
          gte(outreachMessage.sentAt, startOfDay(now)),
        ),
      );
    const { n, last } = sentToday[0]!;
    if (n >= settings.dailyCap) continue;
    const gapMs = settings.gapMinutes * 60_000 * (1 + jitter(m.id));
    if (last && now.getTime() - new Date(last).getTime() < gapMs) continue;

    const subject = m.subject ?? (await threadSubject(db, t.id)) ?? "";
    const body = `${m.body.trim()}\n\n${signatureOf(c, deps.senderName)}`;
    if (c.dryRun) {
      await db.update(outreachMessage).set({ status: "dry_run", sentAt: now }).where(eq(outreachMessage.id, m.id));
      await db.insert(outreachEvent).values({ campaignId: c.id, targetId: t.id, messageId: m.id, type: "dry_run", note: `Not sent (dry run): to ${to}` });
      deps.log(`  outreach: dry run, ${t.name} (${m.channel}) written, not sent`);
      return true;
    }

    // Claim it with its id set first: from here on, an interruption is checked, never blindly retried.
    const externalId = m.externalId ?? sender.newId();
    const [claimed] = await db
      .update(outreachMessage)
      .set({ status: "sending", externalId, attempts: sql`${outreachMessage.attempts} + 1`, sendAfter: null })
      .where(and(eq(outreachMessage.id, m.id), eq(outreachMessage.status, "approved")))
      .returning({ id: outreachMessage.id });
    if (!claimed) continue;

    const thread = await threadIds(db, t.id, m.id);
    try {
      await sender.send({
        to,
        subject: m.kind === "first" || !subject ? subject : /^re:/i.test(subject) ? subject : `Re: ${subject}`,
        body,
        fromName: deps.senderName,
        externalId,
        inReplyTo: thread.at(-1),
        references: thread.length ? thread : undefined,
      });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      // Still "sending": the next recovery looks for it in Sent before trying again.
      await db.update(outreachMessage).set({ error, sendAfter: new Date(now.getTime() + 15 * 60_000) }).where(eq(outreachMessage.id, m.id));
      deps.log(`  outreach: sending to ${t.name} failed: ${error}`);
      return true;
    }
    await markSent(db, m.id, now, `to ${to}`);
    deps.log(`  outreach: sent to ${t.name} (${m.channel}${m.kind === "followup" ? `, follow-up ${m.step}` : m.kind === "reply" ? ", reply" : ""})`);
    return true;
  }
  return false;
}

/** Sent: the event, and a target not contacted before is now contacted. */
export async function markSent(db: Db, messageId: string, at: Date, note: string) {
  const [m] = await db.update(outreachMessage).set({ status: "sent", sentAt: at, error: null }).where(eq(outreachMessage.id, messageId)).returning();
  if (!m) return;
  await db.insert(outreachEvent).values({ campaignId: m.campaignId, targetId: m.targetId, messageId: m.id, type: "sent", at, note });
  const [t] = await db.select({ stage: target.stage }).from(target).where(eq(target.id, m.targetId));
  if (t?.stage === "new") {
    await db.update(target).set({ stage: "contacted", stageAt: at }).where(eq(target.id, m.targetId));
    await db.insert(outreachEvent).values({ campaignId: m.campaignId, targetId: m.targetId, type: "stage", note: "new → contacted", at, notifiedAt: at });
  }
}

/** The first email's subject, for follow-ups and replies in the same thread. */
async function threadSubject(db: Db, targetId: string): Promise<string | null> {
  const [first] = await db
    .select({ subject: outreachMessage.subject })
    .from(outreachMessage)
    .where(and(eq(outreachMessage.targetId, targetId), eq(outreachMessage.channel, "email"), isNotNull(outreachMessage.subject)))
    .orderBy(asc(outreachMessage.createdAt))
    .limit(1);
  return first?.subject ?? null;
}

/** Message-IDs of the email thread so far, oldest first (sent and received), not counting this one. */
async function threadIds(db: Db, targetId: string, except: string): Promise<string[]> {
  const rows = await db
    .select({ id: outreachMessage.id, externalId: outreachMessage.externalId })
    .from(outreachMessage)
    .where(
      and(
        eq(outreachMessage.targetId, targetId),
        eq(outreachMessage.channel, "email"),
        isNotNull(outreachMessage.externalId),
        inArray(outreachMessage.status, ["sent", "received"]),
      ),
    )
    .orderBy(asc(sql`coalesce(${outreachMessage.sentAt}, ${outreachMessage.receivedAt})`));
  return rows.filter((r) => r.id !== except).map((r) => r.externalId!).slice(-10);
}

/** The last thing sent to a target (for follow-up timing). */
export async function lastSent(db: Db, targetId: string) {
  const [row] = await db
    .select()
    .from(outreachMessage)
    .where(and(eq(outreachMessage.targetId, targetId), eq(outreachMessage.direction, "out"), eq(outreachMessage.status, "sent")))
    .orderBy(desc(outreachMessage.sentAt))
    .limit(1);
  return row ?? null;
}
