/**
 * An email in Gmail's web app, found by its Message-ID (the same search as typing
 * "rfc822msgid:" in Gmail). `account` picks the signed-in account when there are several.
 */
export function gmailLink(messageId: string, account?: string | null): string {
  const id = messageId.trim().replace(/^<|>$/g, "");
  const who = account ? `?authuser=${encodeURIComponent(account)}` : "";
  return `https://mail.google.com/mail/${who}#search/rfc822msgid:${encodeURIComponent(id)}`;
}
