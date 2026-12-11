import type { LlmProvider } from "@jf/core/llm";
import { setting, type Db } from "@jf/db";
import { eq } from "drizzle-orm";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { isCandidate } from "./classify.ts";
import { applicationRefs, processMail, type IncomingMail } from "./process.ts";

/** Where the inbox was left off. UIDs only mean something within one uidValidity. */
interface SyncState {
  uidValidity: string;
  lastUid: number;
  lastSyncAt: string;
  connected: boolean;
  /** Totals since the watcher started tracking, for the Settings page. */
  seen: number;
  recorded: number;
  /** The matching rules the inbox was last read with (RULES_VERSION). */
  version?: number;
}

const KEY = "mail_sync";
/** On a first run (or a reset mailbox), look this far back. */
const INITIAL_DAYS = 30;
/**
 * Bumped when sorting or matching gets better: the last INITIAL_DAYS are read again once,
 * so emails missed or left unmatched before are looked at with the new rules.
 */
const RULES_VERSION = 2;

export async function getMailSync(db: Db): Promise<SyncState | null> {
  const [row] = await db.select().from(setting).where(eq(setting.key, KEY));
  return (row?.value as SyncState | undefined) ?? null;
}

async function saveSync(db: Db, value: SyncState) {
  await db.insert(setting).values({ key: KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value } });
}

export interface WatcherOptions {
  user: string;
  pass: string;
  /** A fresh LLM router per batch (settings may change while it runs). */
  llm: () => Promise<LlmProvider>;
  log: (message: string) => void;
  /**
   * Emails about outreach conversations (see @jf/outreach), looked at before the job ones:
   * `filter` picks them from headers, once per batch; `handle` says whether it was one.
   */
  outreach?: {
    filter: () => Promise<(h: { fromAddress: string; inReplyTo?: string }) => boolean>;
    handle: (mail: OutreachMail, llm: LlmProvider) => Promise<boolean>;
  };
}

/** An email as outreach needs it: with its thread headers. */
export interface OutreachMail extends IncomingMail {
  inReplyTo?: string;
  references?: string[];
  /** Auto-Submitted / X-Autoreply said it's automatic (out of office). */
  autoSubmitted?: boolean;
}

/**
 * Event-driven inbox watcher: one read-only IMAP connection kept in IDLE, so Gmail
 * tells us the moment an email arrives. On every (re)connect it first catches up on
 * anything newer than the last email handled, so nothing is missed while it was down.
 * It never sends, deletes, moves or marks anything as read (mailbox opened read-only,
 * bodies fetched with BODY.PEEK). Returns a function that stops it.
 */
export function watchInbox(db: Db, opts: WatcherOptions): () => Promise<void> {
  let stopped = false;
  let client: ImapFlow | null = null;
  let backoff = 5_000;

  const run = async () => {
    while (!stopped) {
      const c = new ImapFlow({
        host: "imap.gmail.com",
        port: 993,
        secure: true,
        auth: { user: opts.user, pass: opts.pass },
        logger: false,
        // Gmail ends IDLE after ~29 minutes; restart it before that.
        maxIdleTime: 20 * 60_000,
      });
      client = c;
      // A dropped connection is reported here too; without a listener it would end the process. The loop reconnects.
      c.on("error", (e: Error) => opts.log(`mail: ${e.message}`));
      try {
        await c.connect();
        const box = await c.mailboxOpen("INBOX", { readOnly: true });
        opts.log(`mail: watching ${opts.user} (${box.exists} emails in the inbox)`);
        backoff = 5_000;

        // One catch-up at a time; an arrival during one queues another.
        let running: Promise<void> | null = null;
        let again = false;
        const catchUp = () => {
          if (running) {
            again = true;
            return;
          }
          running = (async () => {
            do {
              again = false;
              await syncNew(db, c, String(box.uidValidity), opts).catch((e) => opts.log(`mail: sync failed: ${e instanceof Error ? e.message : e}`));
            } while (again && !stopped);
          })().finally(() => (running = null));
        };
        c.on("exists", () => catchUp());
        catchUp();
        await new Promise<void>((resolve) => c.once("close", resolve));
      } catch (e) {
        opts.log(`mail: ${e instanceof Error ? e.message : String(e)}`);
        if (/auth|credentials|invalid/i.test(String(e))) {
          opts.log("mail: Gmail refused the login; check the Gmail address and app password in Settings → Keys");
          backoff = 30 * 60_000;
        }
      } finally {
        const state = await getMailSync(db);
        if (state) await saveSync(db, { ...state, connected: false });
      }
      if (stopped) break;
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 10 * 60_000);
    }
  };
  const done = run();

  return async () => {
    stopped = true;
    await client?.logout().catch(() => {});
    // Let the loop record the disconnect before the process exits.
    await done;
  };
}

/** Process every email newer than the last one handled (or the last 30 days on a first run). */
async function syncNew(db: Db, c: ImapFlow, uidValidity: string, opts: WatcherOptions) {
  const prev = await getMailSync(db);
  const fresh = !prev || prev.uidValidity !== uidValidity;
  const rescan = !fresh && (prev.version ?? 1) < RULES_VERSION;
  if (rescan) opts.log(`mail: reading the last ${INITIAL_DAYS} days again with the new matching rules`);
  let uids: number[];
  if (fresh || rescan) {
    uids = (await c.search({ since: new Date(Date.now() - INITIAL_DAYS * 86_400_000) }, { uid: true })) || [];
  } else {
    // "n:*" always includes the newest message even when it's older than n; filter.
    uids = ((await c.search({ uid: `${prev.lastUid + 1}:*` }, { uid: true })) || []).filter((u) => u > prev.lastUid);
  }
  const state: SyncState = {
    uidValidity,
    lastUid: fresh ? 0 : prev.lastUid,
    lastSyncAt: new Date().toISOString(),
    connected: true,
    seen: prev && !fresh ? prev.seen : 0,
    recorded: prev && !fresh ? prev.recorded : 0,
    version: RULES_VERSION,
  };
  if (!uids.length) return saveSync(db, state);

  const apps = await applicationRefs(db);
  const companies = [...new Set(apps.map((a) => a.company))];
  const wanted: number[] = [];
  // Headers only first: most emails aren't about jobs and are never downloaded.
  const headers: { uid: number; fromAddress: string; fromName?: string; subject: string; inReplyTo?: string }[] = [];
  for await (const m of c.fetch(uids.join(","), { uid: true, envelope: true }, { uid: true })) {
    const from = m.envelope?.from?.[0];
    if (from?.address) headers.push({ uid: m.uid, fromAddress: from.address, fromName: from.name, subject: m.envelope?.subject ?? "", inReplyTo: m.envelope?.inReplyTo || undefined });
  }
  // Companies you applied to by hand on LinkedIn (its "sent to X" email in this batch) count
  // too: the application is tracked from that email, so their own emails belong to it.
  for (const h of headers) {
    const sentTo = /^jobs-noreply@linkedin\.com$/i.test(h.fromAddress) && h.subject.match(/(?:se ha enviado tu solicitud a|your application was sent to)\s+(.+?)\s*$/i)?.[1];
    if (sentTo) companies.push(sentTo);
  }
  for (const h of headers) if (isCandidate(h, companies)) wanted.push(h.uid);
  const forOutreach = opts.outreach ? await opts.outreach.filter().catch(() => () => false) : () => false;
  const outreachUids = new Set(headers.filter((h) => forOutreach(h)).map((h) => h.uid));

  let llm: LlmProvider | null = null;
  for (const uid of uids.sort((a, b) => a - b)) {
    state.seen++;
    if (wanted.includes(uid) || outreachUids.has(uid)) {
      // BODY.PEEK: reading it doesn't mark it as read.
      const msg = await c.fetchOne(String(uid), { uid: true, envelope: true, source: { maxLength: 400_000 } }, { uid: true });
      if (msg && msg.source) {
        const parsed = await simpleParser(msg.source);
        const from = parsed.from?.value[0];
        llm ??= await opts.llm();
        const incoming: IncomingMail = {
          messageId: parsed.messageId ?? `uid:${uidValidity}:${uid}`,
          uid,
          fromAddress: from?.address ?? "",
          fromName: from?.name || undefined,
          subject: parsed.subject ?? "",
          text: parsed.text ?? "",
          receivedAt: parsed.date ?? msg.envelope?.date ?? new Date(),
        };
        if (outreachUids.has(uid) && opts.outreach) {
          const refs = parsed.references;
          const handled = await opts.outreach
            .handle(
              {
                ...incoming,
                inReplyTo: parsed.inReplyTo || undefined,
                references: refs ? (Array.isArray(refs) ? refs : refs.split(/\s+/)) : undefined,
                autoSubmitted: /auto-(replied|generated)/i.test(String(parsed.headers.get("auto-submitted") ?? "")) || parsed.headers.has("x-autoreply"),
              },
              llm,
            )
            .catch((e) => {
              opts.log(`mail: outreach reply "${incoming.subject}" failed: ${e instanceof Error ? e.message : e}`);
              return false;
            });
          if (handled) {
            state.recorded++;
            state.lastUid = Math.max(state.lastUid, uid);
            continue;
          }
          if (!wanted.includes(uid)) {
            state.lastUid = Math.max(state.lastUid, uid);
            continue;
          }
        }
        const out = await processMail(
          db,
          incoming,
          // Matched against the applications as they are now: an earlier email may have added one.
          { llm },
        );
        if (out.state !== "duplicate") {
          state.recorded++;
          opts.log(`mail: "${parsed.subject ?? ""}" → ${out.state}${"kind" in out ? ` (${out.kind})` : ""}${out.state === "matched" && out.confirmed ? "; it went through, marked sent" : ""}`);
        }
      }
    }
    state.lastUid = Math.max(state.lastUid, uid);
  }
  state.lastSyncAt = new Date().toISOString();
  await saveSync(db, state);
}
