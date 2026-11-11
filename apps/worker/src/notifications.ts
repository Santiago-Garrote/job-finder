/**
 * What the worker tells you, through the channels in NOTIFY (see @jf/notify): an
 * application that needs you (each handoff once), replies worth knowing about, and
 * problems that stop everything (LinkedIn logged out, a security check).
 */
import { application, applicationEvent, job, type Db, type Handoff } from "@jf/db";
import { createNotifier, type Notification } from "@jf/notify";
import { and, eq, isNull, sql } from "drizzle-orm";

const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const link = (applicationId: string) => `${appUrl()}/applications/${applicationId}`;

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
  }
}

export function createWorkerNotifier(db: Db, log: (m: string) => void) {
  const notifier = createNotifier(process.env.NOTIFY);
  if (notifier.unknown.length) log(`notify: not recognised in NOTIFY: ${notifier.unknown.join(", ")}`);
  log(notifier.channels.length ? `notify: ${notifier.channels.join(", ")}` : "notify: NOTIFY not set; notifications go nowhere");
  const lastProblem = new Map<string, number>();

  const send = async (n: Notification) => {
    for (const r of await notifier.notify(n)) if (!r.ok) log(`notify: ${r.channel} failed: ${r.error}`);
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

    /** Something that stops all applying; told at most every 6 hours. */
    async problem(title: string, message: string) {
      if (Date.now() - (lastProblem.get(title) ?? 0) < 6 * 3_600_000) return;
      lastProblem.set(title, Date.now());
      await send({ event: "problem", title, message, url: `${appUrl()}/settings`, priority: "high" });
    },
  };
}
