/**
 * The evening summary: one short message about the day, whatever happened, so the
 * search can be followed without opening the app.
 */

export interface DaySummary {
  /** Applications sent today. */
  sent: number;
  /** Application attempts today (sent, stopped, failed), against the daily cap (0: none). */
  attempts: number;
  cap: number;
  /** Replies from a person today, by kind (interview, offer, assessment, response, rejected). */
  replies: Record<string, number>;
  /** Applications waiting for you right now (handoffs), and of those, new today. */
  needYou: number;
  needYouToday: number;
  /** Jobs found today, and how many of them matched. */
  found: number;
  matched: number;
  /** Applications waiting in the queue. */
  queued: number;
}

const REPLY_LABEL: Record<string, [string, string]> = {
  offer: ["offer", "offers"],
  interview: ["interview invite", "interview invites"],
  assessment: ["assessment", "assessments"],
  response: ["reply", "replies"],
  rejected: ["rejection", "rejections"],
};
const REPLY_ORDER = ["offer", "interview", "assessment", "response", "rejected"];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function formatDailySummary(s: DaySummary): { title: string; message: string; priority: "low" | "default" } {
  const replyTotal = Object.values(s.replies).reduce((a, b) => a + b, 0);
  const replyParts = REPLY_ORDER.filter((k) => s.replies[k]).map((k) => plural(s.replies[k]!, ...REPLY_LABEL[k]!));

  const title = [
    `${plural(s.sent, "application")} sent`,
    replyTotal ? plural(replyTotal, "reply", "replies") : null,
    s.needYou ? `${s.needYou} need${s.needYou === 1 ? "s" : ""} you` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const lines = [
    `Sent ${s.sent} of ${s.attempts} attempt${s.attempts === 1 ? "" : "s"} (${s.cap ? `daily cap ${s.cap}` : "no daily cap"}).`,
    replyParts.length ? `Replies: ${replyParts.join(", ")}.` : "No replies from companies today.",
    s.needYou
      ? `${plural(s.needYou, "application")} waiting for you${s.needYouToday ? ` (${s.needYouToday} new today)` : ""}.`
      : "Nothing waiting for you.",
    `Found ${plural(s.found, "new job")}, ${s.matched} ${s.matched === 1 ? "matches" : "match"}; ${s.queued} in the queue.`,
  ];
  // A day with news from a company is worth a normal notification; otherwise it stays quiet.
  const priority = replyTotal ? "default" : "low";
  return { title: `Today: ${title}`, message: lines.join("\n"), priority };
}
