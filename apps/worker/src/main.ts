/**
 * Background worker: the whole path from search to reply, one step after another as each
 * becomes possible. Single process, the database is the queue. The steps (see PLAN.md,
 * "Pipeline"): run due searches → fetch descriptions and check how each job is applied
 * to → score against the profile → queue matches → apply (gap, daily cap) → re-queue
 * what can move on by itself → bid on Freelancer.com projects → replies from the inbox
 * → "no reply" after 30 days.
 */
import path from "node:path";
import { buildRouter } from "@jf/core/llm";
import {
  applyToJob,
  attemptsToday,
  bidOnJob,
  BrowserBusyError,
  bidsToday,
  FreelancerAuthError,
  nextBid,
  nextQueued,
  queueBids,
  queueMatches,
  readSessionInfo,
  requeueBids,
  requeueStopped,
  runHandoff,
  TOKEN_DAYS,
  tokenAgeDays,
} from "@jf/apply";
import { application, capReached, createDb, dropStrayQuestions, getApplySettings, getLlmConfig, pruneActivity, recordActivity, recordLlmCall, syncSecrets, type ActivityLine, type SecretName } from "@jf/db";
import { eq, sql } from "drizzle-orm";
import { analyzePending, describeNext, dueSearches, runSearch } from "@jf/discovery";
import { markGhosted, watchInbox } from "@jf/mail";
import { handleInbound, handleWhatsApp, outreachFilter, recordAck, runOutreach, senderName, whatsappNumbers } from "@jf/outreach";
import { watchWhatsApp } from "@jf/whatsapp";
import { startPhoneServer } from "@jf/phone";
import { createWorkerNotifier } from "./notifications.ts";

try {
  process.loadEnvFile(path.join(import.meta.dirname, "../../../.env"));
} catch {
  // No .env: rely on the real environment.
}

const TICK_MS = 60_000;
/** After a batch that did work, come back sooner to drain the backlog. */
const BUSY_TICK_MS = 5_000;
const RATE_LIMIT_PAUSE_MS = 15 * 60_000;
/** LinkedIn refuses bursts; one description request every 1–2 minutes stays well under. */
const describeGap = () => 60_000 + Math.random() * 60_000;

const db = createDb();
/**
 * Print a line and keep it for the Activity page. Indented lines are steps of the one
 * before; `about` links a line to its application or job.
 */
const log = (message: string, about: Omit<ActivityLine, "message"> = {}) => {
  console.log(`${new Date().toISOString().slice(11, 19)} ${message}`);
  const detail = /^\s/.test(message);
  void recordActivity(db, { message: message.trim(), detail, ...about });
};
const notify = createWorkerNotifier(db, log);
let stopping = false;
let analysisPausedUntil = 0;
let nextDescribeAt = 0;
let nextGhostCheck = 0;
/** Next Freelancer.com project to judge: a minute after a skip, 10–30 minutes after a bid. */
let nextBidAt = 0;
/** Resolves the current idle sleep early (on shutdown). */
let wake = () => {};

/** Keys saved in Settings → Keys since the last tick: in process.env now, and whatever read one once starts again. */
async function refreshSecrets() {
  const changed: SecretName[] = await syncSecrets(db).catch((e) => {
    log(`keys: couldn't read the saved keys: ${e instanceof Error ? e.message : e}`, { level: "error" });
    return [];
  });
  if (!changed.length) return;
  log(`keys: ${changed.join(", ")} changed`);
  if (changed.includes("GMAIL_USER") || changed.includes("GMAIL_APP_PASSWORD")) {
    await stopMail().catch(() => {});
    stopMail = async () => {};
    startMail();
  }
  // A bid waiting for a token goes now, not in an hour.
  if (changed.includes("FREELANCER_TOKEN")) nextBidAt = 0;
}

async function tick(): Promise<boolean> {
  let busy = false;
  await refreshSecrets();

  for (const s of await dueSearches(db)) {
    if (stopping) return false;
    log(`search "${s.name}"`);
    try {
      const stats = await runSearch(db, s.id, { log: (m) => log(`  ${m}`) });
      busy ||= stats.added > 0;
    } catch (e) {
      log(`  failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (!stopping && Date.now() >= nextDescribeAt) {
    nextDescribeAt = Date.now() + describeGap();
    const d = await describeNext(db, { log: (m) => log(`  ${m}`) });
    if (d.described) log(`  LinkedIn description fetched; ${d.waiting} still waiting`);
    busy ||= d.described > 0;
  }

  const { config } = await getLlmConfig(db);
  const llm = buildRouter(config, process.env, {
    onCall: (r) => recordLlmCall(db, r).catch((e) => log(`llm_call insert failed: ${e}`)),
  });

  if (!stopping && Date.now() >= analysisPausedUntil) {
    const r = await analyzePending(db, llm, { limit: 10, log: (m) => log(`  ${m}`) });
    if (r.rateLimited) analysisPausedUntil = Date.now() + RATE_LIMIT_PAUSE_MS;
    busy ||= r.analyzed + r.failed > 0;
  }

  if (!stopping) {
    await refillQueue();
    startLanes(llm);
  }
  // Outreach campaigns: first messages, follow-ups and the next send (replies arrive through the inbox watcher).
  if (!stopping) {
    busy = (await runOutreach(db, llm, { log }).catch((e) => {
      log(`outreach failed: ${e instanceof Error ? e.message : String(e)}`, { level: "error" });
      return false;
    })) || busy;
  }

  // Tell you about new handoffs and replies (after applying, so a stop is told right away).
  await notify.announce().catch((e) => log(`notify failed: ${e instanceof Error ? e.message : e}`));
  await notify.announceOutreach().catch((e) => log(`notify (outreach) failed: ${e instanceof Error ? e.message : e}`));
  await notify.summary().catch((e) => log(`daily summary failed: ${e instanceof Error ? e.message : e}`));

  // Applications with no reply in 30 days become "ghosted" (checked a few times a day).
  if (!stopping && Date.now() >= nextGhostCheck) {
    nextGhostCheck = Date.now() + 6 * 3_600_000;
    const n = await markGhosted(db);
    if (n) log(`marked ${n} application${n === 1 ? "" : "s"} as ghosted (no reply in 30 days)`);
    // The Activity page keeps a month.
    await pruneActivity(db).catch(() => {});
  }
  return busy;
}

/**
 * The two application lanes, side by side (each its own browser, one application at a
 * time): "linkedin" uses your LinkedIn account (Easy Apply, or finding where a posting's
 * Apply leads, then handing it over), "sites" fills company pages and sends email
 * applications. Each has its own daily limit and pace; a full or logged-out LinkedIn
 * doesn't hold up the other.
 */
type Lane = "linkedin" | "sites";
const lanes: Record<Lane, { running: Promise<void> | null; nextAt: number; nextAutoAt: number }> = {
  linkedin: { running: null, nextAt: 0, nextAutoAt: 0 },
  sites: { running: null, nextAt: 0, nextAutoAt: 0 },
};
let bidding: Promise<void> | null = null;

/** Start each lane (and the bids) that's idle; they run in the background while the loop goes on. */
function startLanes(llm: ReturnType<typeof buildRouter>) {
  for (const lane of ["linkedin", "sites"] as const) {
    if (lanes[lane].running || stopping) continue;
    lanes[lane].running = applyNext(lane, llm)
      .catch((e) => log(`${lane} lane failed: ${e instanceof Error ? e.message : String(e)}`, { level: "error" }))
      .finally(() => (lanes[lane].running = null));
  }
  if (!bidding && !stopping) {
    bidding = bidNext(llm)
      .catch((e) => log(`bids failed: ${e instanceof Error ? e.message : String(e)}`, { level: "error" }))
      .finally(() => (bidding = null));
  }
}

/** What's still running, for a clean stop. */
const inFlight = () => [lanes.linkedin.running, lanes.sites.running, bidding].filter((p): p is Promise<void> => !!p);

/** Stopped applications back in the queue, and new matches into it (once per loop, for both lanes). */
async function refillQueue() {
  const settings = await getApplySettings(db);
  if (!settings.enabled) return;
  const again = await requeueStopped(db, { dryRun: settings.dryRun, emailDryRun: settings.dryRun || settings.email.dryRun });
  if (again) log(`put ${again} stopped application${again === 1 ? "" : "s"} back in the queue`);
  const queued = await queueMatches(db);
  if (queued) log(`queued ${queued} job${queued === 1 ? "" : "s"} for auto-apply`);
  // Whatever way an application stopped needing its questions (another attempt got past them, it was deleted…).
  const stray = await dropStrayQuestions(db);
  if (stray) log(`dropped ${stray} question${stray === 1 ? "" : "s"} no application is waiting on any more`);
}

/**
 * Send the lane's next application if one is due. Applications you asked to run again
 * (answered their questions, "Queue again") start right away, even with auto-apply off.
 * The rest need auto-apply on and the lane's gap since its last one: LinkedIn's random
 * gap from Settings, a short one for company sites. Either way: the lane's daily limit not
 * reached, LinkedIn logged in for the LinkedIn lane, and at least a minute between two.
 */
async function applyNext(lane: Lane, llm: ReturnType<typeof buildRouter>): Promise<void> {
  const state = lanes[lane];
  if (Date.now() < state.nextAt) return;
  const settings = await getApplySettings(db);
  const autoDue = settings.enabled && Date.now() >= state.nextAutoAt;
  const name = lane === "linkedin" ? "LinkedIn" : "company sites and email";
  const cap = lane === "linkedin" ? (settings.dailyCap.linkedin ?? 15) : (settings.dailyCap.other ?? 10);
  const next = await nextQueued(db, lane, { retryOnly: !autoDue });
  if (!next) return;
  if (lane === "linkedin" && !(await readSessionInfo())) {
    state.nextAt = Date.now() + 10 * 60_000;
    log(`"${next.title}" is waiting to be applied to, but LinkedIn isn't logged in; run \`pnpm linkedin:login\``);
    await notify.problem("LinkedIn is logged out", "Applications are waiting. Run `pnpm linkedin:login` on the machine running job-finder.");
    return;
  }
  if (capReached(await attemptsToday(db, lane), cap)) {
    state.nextAt = Date.now() + 30 * 60_000;
    log(`${name}: daily limit of ${cap} reached; "${next.title}" waits until tomorrow`);
    return;
  }

  const about = { applicationId: next.id, jobId: next.jobId };
  const tag = lane === "linkedin" ? "[LinkedIn]" : "[sites]";
  log(`${tag} applying to "${next.title}" at ${next.company}${next.retryNow ? " (you asked to run it again)" : ""}${settings.dryRun ? " (dry run)" : ""}`, about);
  let handedOver = false;
  try {
    const r = await applyToJob(db, llm, next.jobId, {
      lane,
      dryRun: settings.dryRun,
      emailDryRun: settings.dryRun || settings.email.dryRun,
      // A visible window needs a display; the home server has none.
      headless: !settings.showBrowser || (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY),
      log: (m) => log(`  ${tag} ${m}`, about),
    });
    handedOver = !!r.handedOver;
    const outcome = r.outcome.status;
    if (handedOver) log(`  ${tag} → handed to the company-site lane`, about);
    else
      log(`  ${tag} → ${outcome}${"reason" in r.outcome ? `: ${r.outcome.reason}` : ""}`, {
        ...about,
        level: outcome === "submitted" || outcome === "dry_run" ? "info" : outcome === "blocked" || outcome === "logged_out" ? "error" : "warn",
      });
    if (r.outcome.status === "blocked") {
      await notify.problem("LinkedIn showed a security check", "Automatic applying is off. Open LinkedIn in your browser, resolve it, then turn auto-apply on in Settings.");
    }
  } catch (e) {
    if (e instanceof BrowserBusyError) log(`  ${tag} ${e.message} Back in the queue; trying again in a minute.`, { ...about, level: "warn" });
    else log(`  ${tag} failed: ${e instanceof Error ? e.message : String(e)}`, { ...about, level: "error" });
  }
  state.nextAt = Date.now() + 60_000;
  if (!next.retryNow) {
    // LinkedIn: the random gap from Settings (a look-up still used your account). Company sites: share no account, so just a short pause.
    const gap =
      lane === "linkedin" ? settings.minGapSeconds + Math.random() * Math.max(0, settings.maxGapSeconds - settings.minGapSeconds) : 60 + Math.random() * 60;
    state.nextAutoAt = Date.now() + gap * 1000;
  }
  // The other lane may have new work (a handed-over posting): don't wait for the next loop.
  if (handedOver) wake();
}

/**
 * Judge one Freelancer.com project and bid if the AI says so and it clears your minimum
 * pay (see @jf/apply freelancer.ts). Its own switch, dry run and daily cap in Settings.
 */
async function bidNext(llm: ReturnType<typeof buildRouter>): Promise<void> {
  if (Date.now() < nextBidAt) return;
  const { bidding, dailyCap } = await getApplySettings(db);
  if (!bidding.enabled) return;
  const again = await requeueBids(db, { dryRun: bidding.dryRun });
  if (again) log(`put ${again} Freelancer.com bid${again === 1 ? "" : "s"} back in the queue`);
  const queued = await queueBids(db);
  if (queued) log(`queued ${queued} Freelancer.com project${queued === 1 ? "" : "s"} to judge`);
  const next = await nextBid(db);
  if (!next) return;

  if (!bidding.dryRun) {
    const age = await tokenAgeDays(db);
    if (age === null) {
      nextBidAt = Date.now() + 60 * 60_000;
      log(`"${next.title}" is waiting to be bid on, but there's no Freelancer.com token (Settings → Keys)`);
      await notify.problem("Freelancer.com token missing", "Bids are waiting. Paste a Personal Access Token in Settings → Keys, or turn bid dry run back on.");
      return;
    }
    if (age >= TOKEN_DAYS - 4) {
      await notify.problem(
        "Freelancer.com token expires soon",
        `It's ${Math.floor(age)} days old and lasts ${TOKEN_DAYS}. Make a new one at accounts.freelancer.com/settings/develop and paste it in Settings → Keys.`,
      );
    }
  }
  const cap = dailyCap.freelancer ?? 10;
  if (capReached(await bidsToday(db), cap)) {
    nextBidAt = Date.now() + 30 * 60_000;
    log(`daily limit of ${cap} Freelancer.com bids reached; "${next.title}" waits until tomorrow`);
    return;
  }

  const about = { applicationId: next.id, jobId: next.jobId };
  log(`judging "${next.title}" on Freelancer.com${bidding.dryRun ? " (dry run)" : ""}`, about);
  try {
    const r = await bidOnJob(db, llm, next.jobId, { dryRun: bidding.dryRun, log: (m) => log(`  ${m}`, about) });
    const b = r.bid;
    const terms = b ? `${b.amount} ${b.currency}${b.kind === "hourly" ? "/h" : ""}, ~${b.hours} h, ${b.days} days${b.hourlyUsd !== null ? ` ($${b.hourlyUsd}/h)` : ""}` : "";
    const said = { placed: `bid placed: ${terms}`, dry_run: `would bid ${terms} (dry run)`, skipped: `skipped: ${b?.reason ?? ""}`, closed: "no longer open" }[r.outcome];
    log(`  → ${said}`, { ...about, level: r.outcome === "placed" || r.outcome === "dry_run" ? "info" : "warn" });
    nextBidAt = Date.now() + (r.outcome === "placed" ? (10 + Math.random() * 20) * 60_000 : 60_000);
  } catch (e) {
    if (e instanceof FreelancerAuthError) {
      nextBidAt = Date.now() + 60 * 60_000;
      log(`  ${e.message}`, { ...about, level: "error" });
      await notify.problem(
        "Freelancer.com refused the token",
        "Bidding is paused. Make a new token at accounts.freelancer.com/settings/develop and paste it in Settings → Keys.",
      );
      return;
    }
    log(`  failed: ${e instanceof Error ? e.message : String(e)}`, { ...about, level: "error" });
    nextBidAt = Date.now() + 5 * 60_000;
  }
}

/**
 * Handoffs you asked to open ("Open in browser" in the app): one visible window at a
 * time, alongside the queue. Checked every few seconds so the window opens promptly.
 */
let handoffOpen = false;
async function openRequestedHandoff() {
  if (handoffOpen || stopping) return;
  const [next] = await db
    .select({ id: application.id })
    .from(application)
    .where(sql`${application.handoff}->>'state' = 'requested'`)
    .limit(1);
  if (!next) return;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    await db.update(application).set({ handoff: sql`${application.handoff} || '{"state":"waiting"}'::jsonb` }).where(eq(application.id, next.id));
    return log("handoff: there's no screen on this machine to open a window on");
  }
  handoffOpen = true;
  const { config } = await getLlmConfig(db);
  const llm = buildRouter(config, process.env, { onCall: (r) => recordLlmCall(db, r).catch(() => {}) });
  const about = { applicationId: next.id };
  log("handoff: opening the window", about);
  runHandoff(db, next.id, { llm, log: (m) => log(m, about) })
    .then((end) => log(`handoff: ${end === "sent" ? "sent" : end === "closed" ? "window closed" : "timed out"}`, about))
    .catch((e) => log(`handoff failed: ${e instanceof Error ? e.message : e}`, { ...about, level: "error" }))
    .finally(() => (handoffOpen = false));
}

async function main() {
  log("worker started");
  // A handoff window open when the worker last stopped closed with it.
  await db
    .update(application)
    .set({ handoff: sql`${application.handoff} || '{"state":"waiting"}'::jsonb` })
    .where(sql`${application.handoff}->>'state' = 'open'`);
  // Applications cut off by the last stop (the service's stop takes the browser down with
  // it): back in the queue now, instead of blocking their lane until they look stale.
  // A deploy restarts the web app too, so no run of its own is still going.
  const cut = await db
    .update(application)
    .set({ status: "queued", error: null })
    .where(eq(application.status, "in_progress"))
    .returning({ id: application.id });
  if (cut.length) log(`${cut.length} application${cut.length === 1 ? " was" : "s were"} cut off by the last stop; back in the queue`);
  await syncSecrets(db).catch((e) => log(`keys: couldn't read the saved keys: ${e instanceof Error ? e.message : e}`, { level: "error" }));
  startMail();
  startWhatsApp();
  await startPhone();
  const handoffs = setInterval(() => void openRequestedHandoff().catch((e) => log(`handoff check failed: ${e}`)), 3_000);
  while (!stopping) {
    let busy = false;
    try {
      busy = await tick();
    } catch (e) {
      log(`tick failed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    }
    await new Promise<void>((r) => {
      const t = setTimeout(r, busy ? BUSY_TICK_MS : TICK_MS);
      wake = () => {
        clearTimeout(t);
        r();
      };
    });
  }
  clearInterval(handoffs);
  // Let the lanes finish the application they are on.
  await Promise.all(inFlight());
  await stopMail();
  await stopWhatsApp();
  await stopPhone();
  log("worker stopped");
  process.exit(0);
}

// Replies to applications: Gmail tells us the moment one arrives (IMAP IDLE), no polling.
let stopMail = async () => {};
function startMail() {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, "");
  if (!user || !pass) return log("mail: no Gmail address and app password (Settings → Keys); not watching the inbox");
  stopMail = watchInbox(db, {
    user,
    pass,
    llm: async () => {
      const { config } = await getLlmConfig(db);
      return buildRouter(config, process.env, { onCall: (r) => recordLlmCall(db, r).catch(() => {}) });
    },
    log,
    // Replies to outreach: recorded, classified and answered as they arrive; you're told right away.
    outreach: {
      filter: () => outreachFilter(db),
      handle: async (mail, llm) => {
        const out = await handleInbound(db, llm, mail, { senderName: await senderName(db), log });
        if (out) await notify.announceOutreach().catch((e) => log(`notify (outreach) failed: ${e instanceof Error ? e.message : e}`));
        return !!out;
      },
    },
  });
}

/**
 * The phone app's server (PHONE_PORT, 3100 by default, "off" for none): notes for what
 * needs you, kept in step with the database, and your answers back. See @jf/phone.
 */
/**
 * Your WhatsApp, read (never sent) through WhatsApp Web open on this machine with its
 * DevTools port (WHATSAPP_DEVTOOLS, http://127.0.0.1:9222 by default; "off" for none).
 * Messages with your targets arrive the moment WhatsApp Web gets them; see @jf/whatsapp.
 */
let stopWhatsApp = async () => {};
function startWhatsApp() {
  const endpoint = (process.env.WHATSAPP_DEVTOOLS ?? "http://127.0.0.1:9222").trim();
  if (/^off$/i.test(endpoint)) return log("whatsapp: WHATSAPP_DEVTOOLS is off; not reading WhatsApp");
  const llm = async () => {
    const { config } = await getLlmConfig(db);
    return buildRouter(config, process.env, { onCall: (r) => recordLlmCall(db, r).catch(() => {}) });
  };
  stopWhatsApp = watchWhatsApp({
    endpoint,
    phones: () => whatsappNumbers(db),
    log,
    onEvent: async (e) => {
      if (e.kind === "ack") return recordAck(db, e.id, e.ack);
      if (e.kind !== "message") return;
      const out = await handleWhatsApp(db, await llm(), e.message, { live: e.live, senderName: await senderName(db), log });
      if (e.live && out.some((o) => o.what === "reply")) await notify.announceOutreach().catch((err) => log(`notify (outreach) failed: ${err instanceof Error ? err.message : err}`));
    },
  });
}

let stopPhone = async () => {};
async function startPhone() {
  const raw = (process.env.PHONE_PORT ?? "3100").trim();
  if (/^off$/i.test(raw)) return log("phone: PHONE_PORT is off; no phone server");
  try {
    // Phone lines go to the console only: connects and pings would flood the Activity page.
    const server = await startPhoneServer({
      db,
      port: Number(raw) || 3100,
      // For "Write with AI" on a question.
      llm: async () => {
        const { config } = await getLlmConfig(db);
        return buildRouter(config, process.env, { onCall: (r) => recordLlmCall(db, r).catch(() => {}) });
      },
      log: (m) => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`),
    });
    stopPhone = () => server.close();
  } catch (e) {
    log(`phone: couldn't start the phone server: ${e instanceof Error ? e.message : e}`, { level: "error" });
  }
}

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    if (stopping) process.exit(1);
    stopping = true;
    wake();
    log(`${sig}: finishing the current step (send again to force)`);
  });
}

void main();
