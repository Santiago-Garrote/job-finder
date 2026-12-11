/**
 * When the evening summary goes out: SUMMARY_AT in .env ("20:00" by default, "off" for
 * none), in this machine's time zone.
 */
function summaryTime(): { hour: number; minute: number } | null {
  const raw = (process.env.SUMMARY_AT ?? "20:00").trim();
  if (/^off$/i.test(raw)) return null;
  const m = raw.match(/^(\d{1,2}):(\d{2})$/);
  return m ? { hour: Number(m[1]), minute: Number(m[2]) } : { hour: 20, minute: 0 };
}

const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * What the worker tells you, through the channels in NOTIFY (see @jf/notify): an
 * application that needs you (each handoff once), replies worth knowing about, and
 * problems that stop everything (LinkedIn logged out, a security check).
 */
import { attemptsToday } from "@jf/apply";
import { formatDailySummary, REPLY_EVENTS } from "@jf/core";
import { addPhoneNews, application, applicationEvent, campaign, getApplySettings, hasPhones, job, outreachEvent, outreachMessage, search, setting, target, type Db, type Handoff } from "@jf/db";
import { STAGE_LABEL } from "@jf/outreach";
import { createNotifier, type Notification } from "@jf/notify";
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";

const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const link = (applicationId: string) => `${appUrl()}/applications/${applicationId}`;
const targetLink = (campaignId: string, targetId: string) => `${appUrl()}/campaigns/${campaignId}/targets/${targetId}`;

const REPLIES: Record<string, { label: string; priority: Notification["priority"] }> = {
  interview: { label: "interview invite", priority: "high" },
  offer: { label: "offer", priority: "high" },
  assessment: { label: "assessment to do", priority: "high" },
  response: { label: "reply", priority: "default" },
  rejected: { label: "rejected", priority: "default" },
};

function handoffMessage(h: Handoff, j: { title: string; company: string }, missing: string[] | null): Omit<Notification, "event" | "url"> {
  const host = h.url ? new URL(h.url).hostname : "";
  switch (h.kind) {
    case "captcha":
      return { title: `${j.company}: solve a captcha`, message: `${j.title}. Open it: everything gets filled in; solve the captcha and submit.`, priority: "high" };
    case "account":
      return {
        title: `${j.company}: sign in once`,
        message: `${j.title} needs an account on ${host}. Open it, sign in or sign up, and close the window; it applies by itself after that.`,
        priority: "high",
      };
    case "questions": {
      const qs = missing ?? [];
      return {
        title: `${j.company}: ${qs.length || "some"} question${qs.length === 1 ? "" : "s"} for you`,
        message: `${j.title}. Answer once in the app and it carries on: ${qs.map((q) => q.replace(/\*?\s*Obligatorio$/i, "").trim()).join(" · ")}`.slice(0, 900),
      };
    }
    case "finish":
      return { title: `${j.company}: finish this one`, message: `${j.title}: ${h.note}`.slice(0, 900), priority: "high" };
    case "manual":
      return { title: `${j.company}: apply yourself`, message: `${j.title}: ${h.note}`.slice(0, 900) };
    case "confirm":
      return {
        title: `${j.company}: did it go through?`,
        message: `${j.title}: submit was pressed but ${host || "the site"} never confirmed it. Look for their email: if one arrives it's marked sent by itself; otherwise say whether it went through.`,
        priority: "high",
      };
  }
}

export function createWorkerNotifier(db: Db, log: (m: string) => void) {
  const notifier = createNotifier(process.env.NOTIFY);
  if (notifier.unknown.length) log(`notify: not recognised in NOTIFY: ${notifier.unknown.join(", ")}`);
  log(`notify: the phone app${notifier.channels.length ? `, and ${notifier.channels.join(", ")}` : " (no other channels in NOTIFY)"}`);
  const lastProblem = new Map<string, number>();

  /**
   * The phone app's channel: a news note, once a phone is paired. Handoffs are notes of
   * their own there (from the application itself), so they aren't repeated as news.
   */
  const toPhone = async (n: Notification) => {
    if (n.event === "handoff" || !(await hasPhones(db))) return;
    await addPhoneNews(db, { title: n.title, body: n.message, ...(n.url ? { url: n.url } : {}) });
  };

  const send = async (n: Notification) => {
    for (const r of await notifier.notify(n)) if (!r.ok) log(`notify: ${r.channel} failed: ${r.error}`);
    await toPhone(n).catch((e) => log(`notify: phone failed: ${e instanceof Error ? e.message : e}`));
  };

  return {
    /** New handoffs and replies since last time, each told once. */
    async announce() {
      const handoffs = await db
        .select({ id: application.id, handoff: application.handoff, missing: application.missing, title: job.title, company: job.company })
        .from(application)
        .innerJoin(job, eq(job.id, application.jobId))
        .where(sql`${application.handoff} is not null and ${application.handoff}->>'state' = 'waiting' and ${application.handoff}->>'notifiedAt' is null`);
      for (const a of handoffs) {
        const h = a.handoff!;
        await send({ event: "handoff", url: link(a.id), ...handoffMessage(h, a, a.missing) });
        await db.update(application).set({ handoff: { ...h, notifiedAt: new Date().toISOString() } }).where(eq(application.id, a.id));
      }

      /** "Did it go through?" answered by the company's email. */
      const settled = await db
        .select({ id: application.id, handoff: application.handoff, title: job.title, company: job.company })
        .from(application)
        .innerJoin(job, eq(application.jobId, job.id))
        .where(
          sql`${application.handoff}->>'kind' = 'confirm' and ${application.handoff}->>'settledBy' = 'email' and ${application.handoff}->>'settledNotifiedAt' is null`,
        );
      for (const a of settled) {
        await send({
          event: "reply",
          title: `${a.company}: it went through`,
          message: `${a.title}: their email confirmed the application, so it's marked sent.`,
          url: link(a.id),
        });
        await db.update(application).set({ handoff: { ...a.handoff!, settledNotifiedAt: new Date().toISOString() } }).where(eq(application.id, a.id));
      }

      const events = await db
        .select({ id: applicationEvent.id, type: applicationEvent.type, note: applicationEvent.note, applicationId: applicationEvent.applicationId, title: job.title, company: job.company })
        .from(applicationEvent)
        .innerJoin(application, eq(application.id, applicationEvent.applicationId))
        .innerJoin(job, eq(job.id, application.jobId))
        .where(isNull(applicationEvent.notifiedAt));
      for (const e of events) {
        const reply = REPLIES[e.type];
        if (reply) {
          await send({
            event: "reply",
            title: `${e.company}: ${reply.label}`,
            message: `${e.title}${e.note ? `: ${e.note}` : ""}`.slice(0, 900),
            url: link(e.applicationId),
            priority: reply.priority,
          });
        }
        await db.update(applicationEvent).set({ notifiedAt: new Date() }).where(and(eq(applicationEvent.id, e.id), isNull(applicationEvent.notifiedAt)));
      }
    },

    /** Once a day, after SUMMARY_AT: what the day brought. The date it went out is kept, so restarts don't repeat it. */
    async summary() {
      const at = summaryTime();
      if (!at) return;
      const now = new Date();
      if (now.getHours() * 60 + now.getMinutes() < at.hour * 60 + at.minute) return;
      const today = localDate(now);
      const [row] = await db.select().from(setting).where(eq(setting.key, "daily_summary"));
      if ((row?.value as { lastSent?: string } | undefined)?.lastSent === today) return;

      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      const n = (q: ReturnType<typeof sql>) => sql<number>`(${q})`.mapWith(Number);
      const [[counts], replies, settings, attempts] = await Promise.all([
        db
          .select({
            sent: n(sql`select count(*) from ${application} where ${application.submittedAt} >= ${start.toISOString()}::timestamptz`),
            needYou: n(sql`select count(*) from ${application} where ${application.handoff}->>'state' in ('waiting', 'requested', 'open')`),
            needYouToday: n(sql`select count(*) from ${application} where ${application.handoff}->>'state' in ('waiting', 'requested', 'open') and (${application.handoff}->>'at')::timestamptz >= ${start.toISOString()}::timestamptz`),
            found: n(sql`select count(*) from ${job} where ${job.discoveredAt} >= ${start.toISOString()}::timestamptz`),
            matched: n(sql`select count(*) from ${job} join ${search} on ${search.id} = ${job.searchId} where ${job.discoveredAt} >= ${start.toISOString()}::timestamptz and ${job.matchScore} >= ${search.minScore}`),
            queued: n(sql`select count(*) from ${application} where ${application.status} = 'queued'`),
          })
          .from(sql`(select 1) as one`),
        db
          .select({ type: applicationEvent.type, n: sql<number>`count(*)`.mapWith(Number) })
          .from(applicationEvent)
          .where(gte(applicationEvent.at, start))
          .groupBy(applicationEvent.type),
        getApplySettings(db),
        attemptsToday(db),
      ]);
      const s = formatDailySummary({
        ...counts!,
        attempts,
        cap: settings.dailyCap.linkedin ?? 15,
        replies: Object.fromEntries(replies.filter((r) => REPLY_EVENTS.has(r.type)).map((r) => [r.type, r.n])),
      });
      await send({ event: "summary", url: `${appUrl()}/`, ...s });
      await db
        .insert(setting)
        .values({ key: "daily_summary", value: { lastSent: today } })
        .onConflictDoUpdate({ target: setting.key, set: { value: { lastSent: today } } });
    },

    /**
     * Outreach: you're told when a prospect changes stage (engaged, meeting, won, lost), and
     * when a reply waits for you. Each told once; a stage change and the answer waiting
     * because of the same reply are one notification.
     */
    async announceOutreach() {
      const pending = await db
        .select({ e: outreachEvent, targetName: target.name, campaignName: campaign.name, kind: outreachMessage.kind })
        .from(outreachEvent)
        .innerJoin(target, eq(target.id, outreachEvent.targetId))
        .innerJoin(campaign, eq(campaign.id, outreachEvent.campaignId))
        .leftJoin(outreachMessage, eq(outreachMessage.id, outreachEvent.messageId))
        .where(and(isNull(outreachEvent.notifiedAt), inArray(outreachEvent.type, ["stage", "drafted"])));
      const told = new Set<string>();
      for (const { e, targetName, campaignName, kind } of pending) {
        const isStage = e.type === "stage";
        const waits = e.type === "drafted" && kind === "reply";
        if ((isStage || waits) && !told.has(e.targetId)) {
          told.add(e.targetId);
          const [reply] = await db
            .select({ body: outreachMessage.body, objection: outreachMessage.objection })
            .from(outreachMessage)
            .where(and(eq(outreachMessage.targetId, e.targetId), eq(outreachMessage.direction, "in")))
            .orderBy(desc(outreachMessage.receivedAt))
            .limit(1);
          const [draft] = await db
            .select({ status: outreachMessage.status, error: outreachMessage.error })
            .from(outreachMessage)
            .where(and(eq(outreachMessage.targetId, e.targetId), eq(outreachMessage.direction, "out"), eq(outreachMessage.kind, "reply"), inArray(outreachMessage.status, ["draft", "approved"])))
            .orderBy(desc(outreachMessage.createdAt))
            .limit(1);
          const to = isStage ? (e.note?.split(" → ")[1] as keyof typeof STAGE_LABEL | undefined) : undefined;
          const said = reply ? `"${reply.body.replace(/\s+/g, " ").slice(0, 280)}"` : "";
          const next = draft?.status === "draft" ? `Your answer is waiting: ${draft.error ?? "approve it"}` : draft?.status === "approved" ? "An answer goes by itself shortly." : "";
          await send({
            event: "reply",
            title: `${targetName}: ${to ? STAGE_LABEL[to] ?? to : "answer waiting"}`,
            message: [`${campaignName}.`, said, reply?.objection ? `Objection: ${reply.objection}` : "", next].filter(Boolean).join(" ").slice(0, 900),
            url: targetLink(e.campaignId, e.targetId),
            priority: to === "lost" ? "default" : "high",
          });
        }
        await db.update(outreachEvent).set({ notifiedAt: new Date() }).where(and(eq(outreachEvent.id, e.id), isNull(outreachEvent.notifiedAt)));
      }
    },

    /** Something that stops all applying; told at most every 6 hours. */
    async problem(title: string, message: string) {
      if (Date.now() - (lastProblem.get(title) ?? 0) < 6 * 3_600_000) return;
      lastProblem.set(title, Date.now());
      await send({ event: "problem", title, message, url: `${appUrl()}/settings`, priority: "high" });
    },
  };
}
