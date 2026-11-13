import type { LlmProvider } from "@jf/core/llm";
import { job, type ApplyRoute, type Db } from "@jf/db";
import { eq } from "drizzle-orm";
import { z } from "zod";

/**
 * How a posting outside LinkedIn wants applications: by email (and with what subject),
 * on a site, or it doesn't say. Hiring-system boards (Greenhouse, Lever, Ashby) are their
 * own application page; anything else (Hacker News posts, We Work Remotely) is read once by
 * the AI and kept on the job.
 */
const BOARD_SOURCES = new Set(["greenhouse", "lever", "ashby", "workable"]);

const Route = z.object({
  method: z.enum(["email", "site", "none"]).describe("email: it says to email an address. site: it links a page to apply on. none: it says neither"),
  email: z.string().nullable().describe("The address to email, written out normally (\"jobs at acme dot com\" → jobs@acme.com); null unless method is email"),
  url: z.string().nullable().describe("The page to apply on, exactly as given; null unless method is site"),
  subject: z.string().nullable().describe("A subject line or text the posting asks applicants to use (\"put HN in the subject\" → \"HN\"), or null"),
  instructions: z.string().describe("Anything else it asks of applicants (what to include, a question to answer), in one sentence; empty when nothing"),
});

const ROUTE_SYSTEM = `You read a job posting and say how it wants people to apply.
Prefer what the posting explicitly says ("email us at", "apply at", "send your CV to"). When it gives both an application page and an email, choose the application page, unless it says to email. A link to the company's homepage or product isn't an application page; only a careers/jobs/apply link or a hiring-system page (Greenhouse, Lever, Ashby, Workable…) is. Don't invent an address or a link.`;

const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

/** Hold the AI to what it may answer: a real-looking address or http(s) link, or "none". */
export function cleanRoute(r: z.infer<typeof Route>): ApplyRoute {
  const email = r.email?.trim().replace(/^mailto:/i, "") ?? null;
  const url = r.url?.trim() ?? null;
  if (r.method === "email" && email && EMAIL.test(email)) return { method: "email", email, url: null, subject: r.subject?.trim() || null, instructions: r.instructions.trim() };
  if (r.method === "site" && url && /^https?:\/\/\S+$/i.test(url)) return { method: "site", email: null, url, subject: null, instructions: r.instructions.trim() };
  return { method: "none", email: null, url: null, subject: null, instructions: r.instructions.trim() };
}

export async function applyRoute(db: Db, llm: LlmProvider, j: typeof job.$inferSelect): Promise<ApplyRoute> {
  if (j.applyHow) return j.applyHow;
  let route: ApplyRoute;
  if (BOARD_SOURCES.has(j.source)) {
    route = { method: "site", email: null, url: j.applyUrl ?? j.url, subject: null, instructions: "" };
  } else {
    const res = await llm.generateObject({
      task: "extract",
      step: "apply-route",
      system: ROUTE_SYSTEM,
      prompt: `<posting title="${j.title}" company="${j.company}" url="${j.url}">\n${(j.description ?? "").slice(0, 12_000)}\n</posting>`,
      schema: Route,
      schemaName: "apply_route",
      maxTokens: 800,
    });
    route = cleanRoute(res.object);
  }
  await db
    .update(job)
    .set({ applyHow: route, ...(route.method === "site" ? { applyUrl: route.url } : {}) })
    .where(eq(job.id, j.id));
  return route;
}
