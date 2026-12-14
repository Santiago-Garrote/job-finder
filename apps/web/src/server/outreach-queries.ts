import "server-only";
import { application, applicationEvent, campaign, contactPoint, job, material, outreachEvent, outreachMessage, target, TARGET_STAGES, type TargetStage } from "@jf/db";
import { and, asc, desc, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import { campaignStats, campaignStep, nextFollowUpAt, type StatsReceipt } from "@jf/outreach";
import { connection } from "next/server";
import { db } from "./db";

const count = sql<number>`count(*)`.mapWith(Number);

// Every loader awaits connection(), like queries.ts: Postgres reads happen per request, never at prerender.
export async function loadCampaigns() {
  await connection();
  const rows = await db.select().from(campaign).orderBy(desc(campaign.createdAt));
  const stages = await db.select({ campaignId: target.campaignId, stage: target.stage, n: count }).from(target).groupBy(target.campaignId, target.stage);
  return rows.map((c) => {
    const byStage = Object.fromEntries(TARGET_STAGES.map((s) => [s, 0])) as Record<TargetStage, number>;
    for (const s of stages) if (s.campaignId === c.id) byStage[s.stage] = s.n;
    return { ...c, byStage, total: Object.values(byStage).reduce((a, b) => a + b, 0) };
  });
}

export async function loadCampaign(id: string) {
  await connection();
  const [c] = await db.select().from(campaign).where(eq(campaign.id, id));
  if (!c) return null;
  // Subqueries name the outer table themselves: in a query on one table, drizzle leaves
  // ${target.id} unqualified, and inside the subquery "id" would be the inner table's.
  const targets = await db
    .select({
      t: target,
      contacts: sql<number>`(select count(*) from ${contactPoint} where ${contactPoint.targetId} = "target"."id" and ${contactPoint.status} in ('verified','unverified'))`.mapWith(Number),
      unverified: sql<number>`(select count(*) from ${contactPoint} where ${contactPoint.targetId} = "target"."id" and ${contactPoint.status} = 'unverified')`.mapWith(Number),
      lastAt: sql<Date | null>`(select max(${outreachEvent.at}) from ${outreachEvent} where ${outreachEvent.targetId} = "target"."id")`.mapWith(toDate),
      lastSentAt: sql<Date | null>`(select max(${outreachMessage.sentAt}) from ${outreachMessage} where ${outreachMessage.targetId} = "target"."id" and ${outreachMessage.direction} = 'out' and ${outreachMessage.status} = 'sent')`.mapWith(toDate),
      lastSentChannel: sql<string | null>`(select ${outreachMessage.channel} from ${outreachMessage} where ${outreachMessage.targetId} = "target"."id" and ${outreachMessage.direction} = 'out' and ${outreachMessage.status} = 'sent' order by ${outreachMessage.sentAt} desc limit 1)`,
      followUps: sql<number>`(select count(*) from ${outreachMessage} where ${outreachMessage.targetId} = "target"."id" and ${outreachMessage.kind} = 'followup' and ${outreachMessage.step} > 0 and ${outreachMessage.status} = 'sent')`.mapWith(Number),
      pending: sql<number>`(select count(*) from ${outreachMessage} where ${outreachMessage.targetId} = "target"."id" and ${outreachMessage.direction} = 'out' and ${outreachMessage.status} in ('draft', 'approved', 'sending', 'failed'))`.mapWith(Number),
      replyWaiting: sql<number>`(select count(*) from ${outreachMessage} where ${outreachMessage.targetId} = "target"."id" and ${outreachMessage.direction} = 'out' and ${outreachMessage.kind} = 'reply' and ${outreachMessage.status} = 'draft')`.mapWith(Number),
      lastIn: sql<{ at: string; body: string; cls: string | null; objection: string | null } | null>`(select json_build_object('at', ${outreachMessage.receivedAt}, 'body', left(${outreachMessage.body}, 240), 'cls', ${outreachMessage.replyClass}, 'objection', ${outreachMessage.objection}) from ${outreachMessage} where ${outreachMessage.targetId} = "target"."id" and ${outreachMessage.direction} = 'in' and coalesce(${outreachMessage.replyClass}, 'other') not in ('automatic', 'bounce') order by ${outreachMessage.receivedAt} desc limit 1)`,
      objection: sql<string | null>`(select ${outreachMessage.objection} from ${outreachMessage} where ${outreachMessage.targetId} = "target"."id" and ${outreachMessage.objection} is not null order by ${outreachMessage.receivedAt} desc limit 1)`,
    })
    .from(target)
    .where(eq(target.campaignId, id))
    .orderBy(sql`array_position(array['meeting','engaged','contacted','new','won','lost']::text[], ${target.stage}::text)`, sql`${target.fit} desc nulls last`, asc(target.name));
  return {
    campaign: c,
    targets: targets.map((r) => ({ ...r, step: campaignStep({ stage: r.t.stage, verified: !!r.t.verifiedAt, pending: r.pending }), nextFollowUp: nextFollowUpAt(r.lastSentAt, r.followUps, c.followUp.days) })),
  };
}

export type CampaignTargetRow = NonNullable<Awaited<ReturnType<typeof loadCampaign>>>["targets"][number];

const toDate = (v: unknown) => (v ? new Date(v as string) : null);

/** A campaign's messages that are ours and haven't gone yet: drafts, queued, failed. */
export async function loadCampaignPending(id: string) {
  await connection();
  return db
    .select({ m: outreachMessage, targetName: target.name, campaignName: campaign.name, campaignId: campaign.id, channels: campaign.channels, to: contactPoint.value })
    .from(outreachMessage)
    .innerJoin(target, eq(target.id, outreachMessage.targetId))
    .innerJoin(campaign, eq(campaign.id, outreachMessage.campaignId))
    .leftJoin(contactPoint, eq(contactPoint.id, outreachMessage.contactPointId))
    .where(and(eq(outreachMessage.campaignId, id), eq(outreachMessage.direction, "out"), inArray(outreachMessage.status, ["draft", "approved", "sending", "failed"])))
    .orderBy(asc(outreachMessage.createdAt));
}

export async function loadTarget(id: string) {
  await connection();
  const [row] = await db.select({ t: target, c: campaign }).from(target).innerJoin(campaign, eq(campaign.id, target.campaignId)).where(eq(target.id, id));
  if (!row) return null;
  const [contacts, materials, messages, events] = await Promise.all([
    db.select().from(contactPoint).where(eq(contactPoint.targetId, id)).orderBy(asc(contactPoint.channel), asc(contactPoint.priority)),
    db.select().from(material).where(eq(material.targetId, id)).orderBy(asc(material.createdAt)),
    db
      .select({ m: outreachMessage, to: contactPoint.value })
      .from(outreachMessage)
      .leftJoin(contactPoint, eq(contactPoint.id, outreachMessage.contactPointId))
      .where(eq(outreachMessage.targetId, id))
      .orderBy(asc(sql`coalesce(${outreachMessage.sentAt}, ${outreachMessage.receivedAt}, ${outreachMessage.createdAt})`)),
    db.select().from(outreachEvent).where(eq(outreachEvent.targetId, id)).orderBy(desc(outreachEvent.at)).limit(100),
  ]);
  return { target: row.t, campaign: row.c, contacts, materials, messages, events };
}

const pendingOut = (statuses: ("draft" | "approved" | "failed")[]) =>
  db
    .select({ m: outreachMessage, targetName: target.name, campaignName: campaign.name, campaignId: campaign.id, channels: campaign.channels, to: contactPoint.value })
    .from(outreachMessage)
    .innerJoin(target, eq(target.id, outreachMessage.targetId))
    .innerJoin(campaign, eq(campaign.id, outreachMessage.campaignId))
    .leftJoin(contactPoint, eq(contactPoint.id, outreachMessage.contactPointId))
    .where(and(eq(outreachMessage.direction, "out"), inArray(outreachMessage.status, statuses)))
    .orderBy(asc(outreachMessage.createdAt))
    .limit(100);

export type PendingMessage = Awaited<ReturnType<typeof pendingOut>>[number];

/**
 * What to do today, across every campaign: answers waiting for you first, then drafts,
 * failed sends, targets to check, and what goes out by itself next. Job search is in it
 * through its applications (needing you, and replies this week).
 */
export async function loadToday() {
  await connection();
  const weekAgo = new Date(Date.now() - 7 * 86_400_000);
  const [drafts, failed, queued, toVerify, stageChanges, jobsNeedYou, jobReplies] = await Promise.all([
    pendingOut(["draft"]),
    pendingOut(["failed"]),
    pendingOut(["approved"]),
    db
      .select({ id: target.id, name: target.name, campaignId: target.campaignId, campaignName: campaign.name, fit: target.fit })
      .from(target)
      .innerJoin(campaign, eq(campaign.id, target.campaignId))
      .where(and(isNull(target.verifiedAt), eq(target.stage, "new"), eq(target.doNotContact, false), ne(campaign.kind, "job_search")))
      .orderBy(sql`${target.fit} desc nulls last`)
      .limit(20),
    db
      .select({ e: outreachEvent, targetName: target.name, campaignName: campaign.name })
      .from(outreachEvent)
      .innerJoin(target, eq(target.id, outreachEvent.targetId))
      .innerJoin(campaign, eq(campaign.id, outreachEvent.campaignId))
      .where(and(eq(outreachEvent.type, "stage"), gte(outreachEvent.at, weekAgo), sql`${outreachEvent.note} <> 'new → contacted'`))
      .orderBy(desc(outreachEvent.at))
      .limit(20),
    db.select({ n: count }).from(application).where(inArray(application.status, ["needs_attention", "external"])),
    db
      .select({ id: applicationEvent.id, type: applicationEvent.type, at: applicationEvent.at, applicationId: applicationEvent.applicationId, company: job.company, title: job.title })
      .from(applicationEvent)
      .innerJoin(application, eq(application.id, applicationEvent.applicationId))
      .innerJoin(job, eq(job.id, application.jobId))
      .where(and(gte(applicationEvent.at, weekAgo), inArray(applicationEvent.type, ["response", "assessment", "interview", "offer"])))
      .orderBy(desc(applicationEvent.at))
      .limit(10),
  ]);
  const replies = drafts.filter((d) => d.m.kind === "reply");
  return {
    replies,
    drafts: drafts.filter((d) => d.m.kind !== "reply"),
    failed,
    queued,
    toVerify,
    stageChanges,
    jobs: { needYou: jobsNeedYou[0]?.n ?? 0, replies: jobReplies },
  };
}

/** The rows a campaign's numbers are worked out from (see @jf/outreach campaignStats); every campaign's together when no id is given. */
export async function loadCampaignStats(id?: string) {
  await connection();
  const [targets, messages, receipts] = await Promise.all([
    db.select({ id: target.id, name: target.name, stage: target.stage }).from(target).where(id ? eq(target.campaignId, id) : undefined),
    db
      .select({
        targetId: outreachMessage.targetId,
        channel: outreachMessage.channel,
        direction: outreachMessage.direction,
        kind: outreachMessage.kind,
        step: outreachMessage.step,
        status: outreachMessage.status,
        at: sql<Date>`coalesce(${outreachMessage.sentAt}, ${outreachMessage.receivedAt}, ${outreachMessage.createdAt})`.mapWith((v) => new Date(v)),
        replyClass: outreachMessage.replyClass,
        objection: outreachMessage.objection,
      })
      .from(outreachMessage)
      .where(id ? eq(outreachMessage.campaignId, id) : undefined),
    db
      .select({ channel: outreachMessage.channel, type: outreachEvent.type })
      .from(outreachEvent)
      .innerJoin(outreachMessage, eq(outreachMessage.id, outreachEvent.messageId))
      .where(and(id ? eq(outreachEvent.campaignId, id) : undefined, inArray(outreachEvent.type, ["delivered", "opened", "bounced"]))),
  ]);
  return campaignStats(targets, messages, receipts as StatsReceipt[]);
}
