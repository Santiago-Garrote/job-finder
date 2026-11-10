/**
 * Background worker: runs saved searches on their interval and extracts requirements
 * for newly found jobs. Single process, the database is the queue.
 */
import path from "node:path";
import { buildRouter } from "@jf/core/llm";
import { createDb, getLlmConfig, recordLlmCall } from "@jf/db";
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

  if (!stopping && Date.now() >= analysisPausedUntil) {
    const { config } = await getLlmConfig(db);
    const llm = buildRouter(config, process.env, {
      onCall: (r) => recordLlmCall(db, r).catch((e) => log(`llm_call insert failed: ${e}`)),
    });
    const r = await analyzePending(db, llm, { limit: 10, log: (m) => log(`  ${m}`) });
    if (r.rateLimited) analysisPausedUntil = Date.now() + RATE_LIMIT_PAUSE_MS;
    busy ||= r.analyzed + r.failed > 0;
  }
  return busy;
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
