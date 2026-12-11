import type { ReplyClass, TargetStage } from "@jf/db";

/** Forward order; lost sits outside it (it can follow any stage). */
const ORDER: TargetStage[] = ["new", "contacted", "engaged", "meeting", "won"];
const rank = (s: TargetStage) => ORDER.indexOf(s);

/**
 * Where a reply moves a target. Replies only move it forward (a question after a meeting
 * is still a meeting); a no ends it at any point before won. Bounces, auto-replies and
 * anything unclear change nothing.
 */
export function stageAfterReply(current: TargetStage, cls: ReplyClass): TargetStage {
  if (current === "won") return current;
  switch (cls) {
    case "not_interested":
    case "opt_out":
      return "lost";
    case "interested":
    case "question":
      return current === "lost" ? "engaged" : rank(current) < rank("engaged") ? "engaged" : current;
    case "meeting":
      return current === "lost" || rank(current) < rank("meeting") ? "meeting" : current;
    default:
      return current;
  }
}

/** A reply that ends the conversation: nothing more is sent to them. */
export const stopsContact = (cls: ReplyClass) => cls === "not_interested" || cls === "opt_out";

/** A person wrote back (not a bounce or a robot): pending follow-ups are cancelled. */
export const isHuman = (cls: ReplyClass) => cls !== "automatic" && cls !== "bounce";

/**
 * You're told about a target when its stage changes, except the first send (new →
 * contacted), which you started yourself or allowed.
 */
export const notifiesYou = (before: TargetStage, after: TargetStage) => before !== after && after !== "contacted";

export const STAGE_LABEL: Record<TargetStage, string> = {
  new: "Not contacted",
  contacted: "Contacted",
  engaged: "Engaged",
  meeting: "Meeting",
  won: "Won",
  lost: "Lost",
};

/**
 * The step of the campaign a target is at, for the campaign's sections. One per target,
 * the first that applies: closed (won/lost) → in a conversation (engaged/meeting) →
 * something of ours waiting to go (or a verified target still to write to) → still to
 * verify → contacted and waiting for an answer.
 */
export type CampaignStep = "verify" | "send" | "waiting" | "talking" | "closed";

export function campaignStep(t: { stage: TargetStage; verified: boolean; pending: number }): CampaignStep {
  if (t.stage === "won" || t.stage === "lost") return "closed";
  if (t.stage === "engaged" || t.stage === "meeting") return "talking";
  if (t.pending > 0) return "send";
  if (t.stage === "new") return t.verified ? "send" : "verify";
  return "waiting";
}

/**
 * When the next follow-up is due, from the last message sent and the follow-ups already
 * sent; null when the policy has run out (all follow-ups sent, no answer).
 */
export function nextFollowUpAt(lastSentAt: Date | null, followUpsSent: number, days: number[]): Date | null {
  const d = days[followUpsSent];
  if (!lastSentAt || d === undefined) return null;
  return new Date(lastSentAt.getTime() + d * 86_400_000);
}
