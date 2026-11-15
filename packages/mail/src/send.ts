import { createTransport } from "nodemailer";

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
    });
    return { messageId: info.messageId };
  } finally {
    transport.close();
  }
}
