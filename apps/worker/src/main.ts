/**
 * Background worker: runs saved searches on their interval and extracts requirements
 * for newly found jobs. Single process, the database is the queue.
 */
import path from "node:path";
import { buildRouter } from "@jf/core/llm";
import { applyToJob, attemptsToday, nextQueued, queueMatches, readSessionInfo } from "@jf/apply";
import { createDb, getApplySettings, getLlmConfig, recordLlmCall } from "@jf/db";
import { analyzePending, describeNext, dueSearches, runSearch } from "@jf/discovery";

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
const log = (message: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${message}`);
let stopping = false;
let analysisPausedUntil = 0;
let nextDescribeAt = 0;
let nextApplyAt = 0;
/** Resolves the current idle sleep early (on shutdown). */
let wake = () => {};

async function tick(): Promise<boolean> {
  let busy = false;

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

  if (!stopping && Date.now() >= nextApplyAt) await applyNext(llm);
  return busy;
}

/**
 * Auto-apply: queue matches from auto-apply searches, then send one application if the
 * kill switch is on, LinkedIn is logged in, today's cap isn't reached and the random
 * gap since the last one has passed.
 */
async function applyNext(llm: ReturnType<typeof buildRouter>): Promise<void> {
  const settings = await getApplySettings(db);
  if (!settings.enabled) return;
  if (!(await readSessionInfo())) {
    nextApplyAt = Date.now() + 10 * 60_000;
    log("auto-apply is on but LinkedIn isn't logged in; run `pnpm linkedin:login`");
    return;
  }
  const queued = await queueMatches(db);
  if (queued) log(`queued ${queued} job${queued === 1 ? "" : "s"} for auto-apply`);
  const cap = settings.dailyCap.linkedin ?? 15;
  if ((await attemptsToday(db)) >= cap) return;
  const next = await nextQueued(db);
  if (!next) return;

  log(`applying to "${next.title}" at ${next.company}${settings.dryRun ? " (dry run)" : ""}`);
  try {
    const r = await applyToJob(db, llm, next.jobId, {
      dryRun: settings.dryRun,
      // A visible window needs a display; the home server has none.
      headless: !settings.showBrowser || (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY),
      log: (m) => log(`  ${m}`),
    });
    log(`  → ${r.outcome.status}${"reason" in r.outcome ? `: ${r.outcome.reason}` : ""}`);
  } catch (e) {
    log(`  failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  const gap = settings.minGapSeconds + Math.random() * Math.max(0, settings.maxGapSeconds - settings.minGapSeconds);
  nextApplyAt = Date.now() + gap * 1000;
}

async function main() {
  log("worker started");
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
  log("worker stopped");
  process.exit(0);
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
