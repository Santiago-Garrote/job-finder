import path from "node:path";
import type { Profile } from "@jf/core";
import type { LlmProvider } from "@jf/core/llm";
import { application, job, type ApplyRoute, type Db, type SentEmail } from "@jf/db";
import { mailCredentials, sendMail } from "@jf/mail";
import { and, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { facts } from "./answer.ts";
import type { EasyApplyOutcome } from "./easy-apply.ts";

/**
 * Applying by email, for postings that say "email us": the AI writes a short email from
 * your profile (the posting's language, its subject if it asks for one, what it asks
 * applicants to include), your tailored CV goes attached, and it's sent from your Gmail,
 * where the inbox watcher sees the reply. In a dry run it's only written, for you to read.
 */
const Email = z.object({
  ruledOut: z
    .string()
    .nullable()
    .describe("When the posting states a hard requirement the candidate clearly doesn't meet (where they must live or be allowed to work, a minimum of years), that requirement and why; otherwise null"),
  subject: z.string().describe("The subject line"),
  body: z.string().describe("The email's text, without a signature: plain text, paragraphs separated by blank lines"),
});

const EMAIL_SYSTEM = `You write a job application email for a candidate, as the candidate, using ONLY the facts given.
- First check the posting's hard requirements: where applicants must be based or allowed to work, minimum years of experience. If the candidate's facts clearly don't meet one (a "US only" role and a candidate living in Argentina), say so in ruledOut; the email won't be sent. Preferences ("nice to have", "ideally") don't rule anyone out.
- Plain text, first person, in the posting's language, 120–220 words. No markdown, no placeholders.
- Open with the role and where they saw it. Then the two or three most relevant things the candidate has really done for this role: name the company or project and the technologies as the facts state them. Don't add numbers, tools or results the facts don't contain.
- If the posting asks applicants to include or answer something, do it when the facts allow; skip what they don't (never promise or invent).
- Confident and specific: no disclaimers, apologies or remarks about what the candidate lacks or their seniority.
- Say the CV is attached. End with a short line about talking further, then a closing ("Best regards,") without the name: the signature with the name follows.
- Subject: the one the posting asks for if it asks for one (use its exact words, then the role); otherwise "<role> – <candidate's name>".`;

/** Your name, phone and links under the email. */
export function signature(p: Profile): string {
  return [p.basics.name, p.basics.phone, ...p.basics.links.map((l) => l.url)].filter(Boolean).join("\n");
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);

/** The body without a last line that's only the name: the signature adds it. */
export function withoutName(body: string, name: string): string {
  return body.trim().replace(new RegExp(`\\n+${escapeRegExp(name)}\\s*$`), "");
}

/** Days within which the same address isn't emailed again (another posting of the same company). */
const RESEND_DAYS = 30;

export async function emailApplication(
  db: Db,
  llm: LlmProvider,
  ctx: { job: typeof job.$inferSelect; profile: Profile; route: ApplyRoute & { method: "email"; email: string }; appId: string; cvPath: string; dryRun: boolean; log: (m: string) => void },
): Promise<{ outcome: EasyApplyOutcome; email: SentEmail | null }> {
  const { job: j, profile: p, route, log } = ctx;
  const [earlier] = await db
    .select({ sentAt: sql<string>`${application.email}->>'sentAt'` })
    .from(application)
    .where(
      and(
        ne(application.id, ctx.appId),
        sql`lower(${application.email}->>'to') = ${route.email.toLowerCase()}`,
        sql`${application.email}->>'sentAt' is not null`,
        sql`(${application.email}->>'sentAt')::timestamptz > now() - make_interval(days => ${RESEND_DAYS})`,
      ),
    )
    .limit(1);
  if (earlier) {
    return { outcome: { status: "cancelled", reason: `You already emailed ${route.email} on ${new Date(earlier.sentAt).toLocaleDateString()}; not emailing them again so soon.` }, email: null };
  }
  if (!ctx.dryRun && !mailCredentials()) {
    return { outcome: { status: "needs_attention", reason: `It applies by email to ${route.email}, but GMAIL_USER / GMAIL_APP_PASSWORD aren't set, so it can't send.` }, email: null };
  }

  log(`Writing the email to ${route.email}`);
  const res = await llm.generateObject({
    task: "answer",
    step: "write-email",
    system: EMAIL_SYSTEM,
    prompt: [
      `Role: ${j.title} at ${j.company}`,
      `Where it was posted: ${j.source === "hackernews" ? "Hacker News (Who is hiring?)" : j.source === "weworkremotely" ? "We Work Remotely" : j.url}`,
      route.subject ? `The posting asks for this in the subject: ${route.subject}` : "",
      route.instructions ? `The posting asks applicants: ${route.instructions}` : "",
      "",
      `<posting>\n${(j.description ?? "").slice(0, 8000)}\n</posting>`,
      "",
      "Candidate facts:",
      facts(p),
    ]
      .filter((l) => l !== "")
      .join("\n"),
    schema: Email,
    schemaName: "application_email",
    maxTokens: 2000,
  });
  if (res.object.ruledOut) {
    log(`Not emailing: ${res.object.ruledOut}`);
    return { outcome: { status: "cancelled", reason: `Not emailed: ${res.object.ruledOut}` }, email: null };
  }
  const body = withoutName(res.object.body, p.basics.name);
  let subject = res.object.subject.trim().replace(/\s+/g, " ");
  // The subject the posting asks for is kept even if the model dropped it.
  if (route.subject && !subject.toLowerCase().includes(route.subject.toLowerCase())) subject = `${route.subject} – ${subject}`;
  if (body.length < 200) throw new Error("The AI's email came out too short; try again.");

  const email: SentEmail = {
    to: route.email,
    subject,
    body: `${body}\n${signature(p)}`,
    attachments: [path.basename(ctx.cvPath)],
  };
  if (ctx.dryRun) {
    log(`Dry run: written, not sent (to ${route.email}: "${subject}")`);
    return { outcome: { status: "dry_run" }, email };
  }
  const { messageId } = await sendMail({
    to: email.to,
    subject: email.subject,
    text: email.body,
    fromName: p.basics.name,
    attachments: [{ filename: path.basename(ctx.cvPath), path: ctx.cvPath }],
  });
  log(`Sent to ${route.email}: "${subject}"`);
  return { outcome: { status: "submitted" }, email: { ...email, messageId, sentAt: new Date().toISOString() } };
}
