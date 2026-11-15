import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { mailCredentials } from "./send.ts";

/** Words around a one-time code, in the languages postings come in. */
const CODE_WORDS = /\b(verification|verify|one[- ]time|passcode|pin|security code|access code|confirmation code|c[oó]digo|code de v[ée]rification|code)\b/i;

/**
 * The one-time code in a verification email ("Your verification code is 482913"), or null.
 * A code is 4–8 digits next to one of the words above; a lone 6-digit number counts when
 * the subject is about verifying. Years, prices and phone-like runs are left alone.
 */
export function codeIn(subject: string, text: string): string | null {
  const body = `${subject}\n${text}`;
  const near = body.match(new RegExp(`${CODE_WORDS.source}[^\\d\\n]{0,80}?(?<!\\d)(\\d{4,8})(?!\\d)`, "i"));
  if (near?.[2] && !/^(19|20)\d{2}$/.test(near[2])) return near[2];
  const after = body.match(new RegExp(`(?<![\\d.,$€])(\\d{4,8})(?![\\d.,])[^\\d\\n]{0,40}${CODE_WORDS.source}`, "i"));
  if (after?.[1] && !/^(19|20)\d{2}$/.test(after[1])) return after[1];
  if (CODE_WORDS.test(subject)) return text.match(/(?<![\d.,$€])\b(\d{6})\b(?![\d.,])/)?.[1] ?? null;
  return null;
}

/**
 * Wait for a verification email that arrived after `since` and return its code: for sites
 * that email one before showing the application (Oracle's candidate sites). Reads the inbox
 * read-only, like the reply watcher. Null when none came within `timeoutMs`.
 */
export async function waitForCode(opts: { since: Date; timeoutMs?: number; log?: (m: string) => void }): Promise<string | null> {
  const creds = mailCredentials();
  if (!creds) return null;
  const deadline = Date.now() + (opts.timeoutMs ?? 120_000);
  const c = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: creds, logger: false });
  await c.connect();
  try {
    await c.mailboxOpen("INBOX", { readOnly: true });
    // A little slack for the site's clock and Gmail's delivery stamp.
    const after = opts.since.getTime() - 60_000;
    while (Date.now() < deadline) {
      // IMAP's SINCE is by day; the exact time is checked below.
      const uids = ((await c.search({ since: new Date(after) }, { uid: true })) || []).sort((a, b) => b - a).slice(0, 15);
      for (const uid of uids) {
        const msg = await c.fetchOne(String(uid), { uid: true, envelope: true, internalDate: true, source: { maxLength: 200_000 } }, { uid: true });
        if (!msg || !msg.source) continue;
        const at = (msg.internalDate instanceof Date ? msg.internalDate : msg.envelope?.date)?.getTime() ?? 0;
        if (at < after) continue;
        const parsed = await simpleParser(msg.source);
        const code = codeIn(parsed.subject ?? "", parsed.text ?? "");
        if (code) {
          opts.log?.(`Found the verification code in "${parsed.subject ?? "an email"}"`);
          return code;
        }
      }
      await new Promise((r) => setTimeout(r, 5_000));
      // A fresh view of the mailbox: NOOP makes the server report new mail.
      await c.noop().catch(() => {});
    }
    return null;
  } finally {
    await c.logout().catch(() => {});
  }
}
