import { createTransport } from "nodemailer";
import { ImapFlow } from "imapflow";

/**
 * Sending from your own Gmail (the same GMAIL_USER / GMAIL_APP_PASSWORD the inbox watcher
 * reads with), so a company's reply lands in the inbox it watches and is matched back.
 */
export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  /** Your name, shown as the sender. */
  fromName: string;
  attachments?: { filename: string; path: string }[];
  /** Set by us instead of the server, so a send can be looked for in Sent before it's tried again. */
  messageId?: string;
  /** Threading: the Message-ID this answers, and the thread's earlier ones. */
  inReplyTo?: string;
  references?: string[];
}

export function mailCredentials(env = process.env): { user: string; pass: string } | null {
  const user = env.GMAIL_USER?.trim();
  const pass = env.GMAIL_APP_PASSWORD?.replace(/\s+/g, "");
  return user && pass ? { user, pass } : null;
}

/** Send it; the Message-ID, to recognise replies by. */
export async function sendMail(m: OutgoingMail, creds = mailCredentials()): Promise<{ messageId: string }> {
  if (!creds) throw new Error("Set the Gmail address and app password in Settings → Keys to send email applications.");
  const transport = createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user: creds.user, pass: creds.pass } });
  try {
    const info = await transport.sendMail({
      from: { name: m.fromName, address: creds.user },
      to: m.to,
      subject: m.subject,
      text: m.text,
      attachments: m.attachments,
      messageId: m.messageId,
      inReplyTo: m.inReplyTo,
      references: m.references,
    });
    return { messageId: info.messageId };
  } finally {
    transport.close();
  }
}

/** A Message-ID of ours, made before sending: `<random@the sender's domain>`. */
export function newMessageId(fromAddress: string): string {
  return `<${crypto.randomUUID()}@${fromAddress.split("@")[1] ?? "job-finder.local"}>`;
}

/**
 * Whether an email with this Message-ID is in the Sent folder: true or false, or null
 * when it can't be told (no credentials, IMAP down). Read-only.
 */
export async function isInSent(messageId: string, creds = mailCredentials()): Promise<boolean | null> {
  if (!creds) return null;
  const c = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: { user: creds.user, pass: creds.pass }, logger: false });
  c.on("error", () => {}); // a failure is the null below
  try {
    await c.connect();
    const sent = (await c.list()).find((b) => b.specialUse === "\\Sent");
    if (!sent) return null;
    await c.mailboxOpen(sent.path, { readOnly: true });
    const found = await c.search({ header: { "message-id": messageId } }, { uid: true });
    return Array.isArray(found) && found.length > 0;
  } catch {
    return null;
  } finally {
    await c.logout().catch(() => {});
  }
}
