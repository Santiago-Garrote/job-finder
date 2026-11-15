import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { LlmProvider } from "@jf/core/llm";
import { renderCvPdf } from "@jf/cv";
import { application, job, type Db, type Handoff } from "@jf/db";
import { waitForCode } from "@jf/mail";
import { eq } from "drizzle-orm";
import type { BrowserContext, Page } from "playwright";
import { answerFields, documentFor } from "./answer.ts";
import { loadProfile } from "./apply.ts";
import { openLinkedInBrowser, openSitesBrowser, saveSiteSessions } from "./browser.ts";
import { openCompanySite } from "./company.ts";
import { cvForJob } from "./cv.ts";
import { openJob } from "./easy-apply.ts";
import { dbRuleStore } from "./rules.ts";
import { SITE } from "./site-form.ts";
import { applicationDir } from "./storage.ts";

/** How long a handoff window waits for you before closing by itself. */
const HANDOFF_TIMEOUT_MS = 2 * 3_600_000;

export type HandoffEnd = "sent" | "closed" | "timeout";

/**
 * Handoff windows open right now, by application: the tab you'd be looking at (the newest
 * one still open) and a way to close the window. The phone's live view (@jf/phone live.ts)
 * shows and drives it from the same process.
 */
export interface OpenHandoff {
  page(): Page | undefined;
  close(): Promise<void>;
}
export const openHandoffs = new Map<string, OpenHandoff>();

/**
 * Your turn on a stopped application, in a visible window:
 * - captcha / finish: the form is filled again up to the final submit (earlier steps
 *   save for real); you solve the captcha or the step it couldn't, and submit
 * - account: the sign-in page; sign in or sign up once, and close the window
 * - manual: the page, as is
 * Seeing the site's "thank you" marks it sent. Closing the window after signing in
 * puts the application back in the queue (it now runs signed in); otherwise it waits
 * for you again. Sign-ins made here are kept for the automatic runs.
 */
export async function runHandoff(db: Db, applicationId: string, opts: { llm: LlmProvider; log: (m: string) => void }): Promise<HandoffEnd> {
  const [row] = await db
    .select({ app: application, job })
    .from(application)
    .innerJoin(job, eq(job.id, application.jobId))
    .where(eq(application.id, applicationId));
  const h = row?.app.handoff;
  if (!row || !h?.url) throw new Error("Nothing to open for this application.");
  const setHandoff = (next: Partial<Handoff> | null) =>
    db.update(application).set({ handoff: next ? { ...h, ...next } : null }).where(eq(application.id, applicationId));

  const onLinkedIn = /(^|\.)linkedin\.com$/.test(new URL(h.url).hostname);
  let context: BrowserContext;
  try {
    // A LinkedIn page needs the LinkedIn login (the queue waits while it's open).
    context = onLinkedIn ? await openLinkedInBrowser({ headless: false }) : await openSitesBrowser();
  } catch (e) {
    await setHandoff({ state: "waiting" });
    throw e;
  }
  await setHandoff({ state: "open" });
  const { log } = opts;
  let end: HandoffEnd = "closed";
  openHandoffs.set(applicationId, {
    page: () => context.pages().filter((pg) => !pg.isClosed()).at(-1),
    close: () => context.close().catch(() => {}),
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(h.url, { waitUntil: "domcontentloaded" });
    if (h.kind === "captcha" || h.kind === "finish") await prefill(db, page, row, { ...opts, onLinkedIn }).catch((e) => log(`  couldn't fill it in again: ${e instanceof Error ? e.message : e}`));
    log(`  handoff window open (${h.kind}); waiting for you`);
    end = await waitForYou(context, onLinkedIn ? undefined : () => saveSiteSessions(context));
  } finally {
    openHandoffs.delete(applicationId);
    await context.close().catch(() => {});
  }

  if (end === "sent") {
    await db
      .update(application)
      .set({ status: "submitted", submittedAt: new Date(), error: null, handoff: { ...h, state: "done" } })
      .where(eq(application.id, applicationId));
    await db.update(job).set({ status: "applied" }).where(eq(job.id, row.job.id));
  } else if (h.kind === "account" && end === "closed") {
    // Signed in (or you'd not have closed it): run it again with the session.
    await db.update(application).set({ status: "queued", error: null, retryNow: true, handoff: null }).where(eq(application.id, applicationId));
  } else {
    await setHandoff({ state: "waiting" });
  }
  return end;
}

/**
 * Fill the form again with the same answers (Easy Apply on LinkedIn, else the company's),
 * leaving it open where it stopped: before the final submit, or at the step it couldn't do.
 */
async function prefill(
  db: Db,
  page: Page,
  row: { app: typeof application.$inferSelect; job: typeof job.$inferSelect },
  opts: { llm: LlmProvider; log: (m: string) => void; onLinkedIn: boolean },
) {
  const p = await loadProfile(db);
  if (!p) return;
  const dir = await applicationDir(row.app.id);
  const opened = opts.onLinkedIn
    ? await openJob(page, { url: page.url(), dir, log: opts.log })
    : await openCompanySite(page, { url: page.url(), dir, log: opts.log, store: dbRuleStore(db), prefill: true });
  if (opened.done) return;
  const cv = await cvForJob(db, opts.llm, row.job, p, opts.log);
  const cvPath = path.join(dir, `${p.profile.basics.name} - CV.pdf`);
  await writeFile(cvPath, await renderCvPdf(cv.document, { lang: cv.lang }));
  await opened.fill({
    cvPath,
    dryRun: true,
    prefill: true,
    llm: opts.llm,
    answer: (fields) => answerFields(fields, { profile: p.profile, llm: opts.llm, job: row.job }),
    document: (question) => documentFor(question, p.profile),
    code: (since) => waitForCode({ since }),
  });
}

/**
 * Until the site says thank you (sent), you close the window, or it times out. `save`
 * keeps sign-ins as they happen: once the last window closes, its cookies are gone.
 */
export async function waitForYou(context: BrowserContext, save?: () => Promise<void>): Promise<HandoffEnd> {
  const deadline = Date.now() + HANDOFF_TIMEOUT_MS;
  let closed = false;
  context.on("close", () => (closed = true));
  while (Date.now() < deadline) {
    const pages = context.pages().filter((pg) => !pg.isClosed());
    if (closed || !pages.length) return "closed";
    for (const pg of pages) {
      const text = await pg.locator("body").innerText({ timeout: 1_000 }).catch(() => "");
      if (SITE.sent.test(text)) {
        await pg.waitForTimeout(3_000).catch(() => {});
        return "sent";
      }
    }
    await save?.().catch(() => {});
    await new Promise((r) => setTimeout(r, 2_000));
  }
  return "timeout";
}
