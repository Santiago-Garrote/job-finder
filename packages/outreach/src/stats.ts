import type { Channel, ReplyClass, TargetStage } from "@jf/db";
import { isHuman } from "./stages.ts";

/**
 * How a campaign is going, from its targets, messages and receipts. Pure: rows in,
 * numbers out (the web app loads the rows).
 */
export interface StatsTarget {
  id: string;
  name: string;
  stage: TargetStage;
}

export interface StatsMessage {
  targetId: string;
  channel: Channel;
  direction: "out" | "in";
  kind: "first" | "followup" | "reply";
  step: number;
  status: string;
  at: Date;
  replyClass: ReplyClass | null;
  objection: string | null;
}

export interface StatsReceipt {
  channel: Channel;
  type: "delivered" | "opened" | "bounced";
}

export interface ChannelStats {
  channel: Channel;
  /** Messages that went out (dry runs not counted). */
  sent: number;
  /** Targets written to on it, and how many of them answered on it. */
  contacted: number;
  replied: number;
  delivered: number;
  read: number;
  bounced: number;
}

export interface CampaignStats {
  targets: number;
  byStage: Record<TargetStage, number>;
  /** Targets something went out to. */
  contacted: number;
  /** Targets a person answered for (auto-replies and bounces don't count). */
  replied: number;
  /** replied / contacted, 0–1; null before anything went out. */
  replyRate: number | null;
  /** Targets now engaged, in a meeting or won. */
  positive: number;
  /** Median hours from the first message to the first answer. */
  medianHoursToReply: number | null;
  byChannel: ChannelStats[];
  /** Which message the first answer came after: the first one, a follow-up, … with how many of each went out. */
  byStep: { label: string; sent: number; answered: number }[];
  /** How people answered: one per target that answered, its latest clear answer ("other" only when nothing was clear). */
  classes: { cls: ReplyClass; n: number }[];
  /** What they said when they said no or hesitated: per target, newest first. */
  objections: { target: string; texts: string[]; at: Date }[];
}

const STAGES: TargetStage[] = ["new", "contacted", "engaged", "meeting", "won", "lost"];

/** Follow-ups the campaign wrote are numbered; ones you sent by hand (step 0) are "more from you". */
const stepLabel = (m: Pick<StatsMessage, "kind" | "step">) =>
  m.kind === "first" ? "First message" : m.kind === "followup" ? (m.step ? `Follow-up ${m.step}` : "More from you (by hand)") : "Your answers";

export function campaignStats(targets: StatsTarget[], messages: StatsMessage[], receipts: StatsReceipt[]): CampaignStats {
  const byStage = Object.fromEntries(STAGES.map((s) => [s, 0])) as Record<TargetStage, number>;
  for (const t of targets) byStage[t.stage]++;
  const name = new Map(targets.map((t) => [t.id, t.name]));

  const sorted = [...messages].sort((a, b) => a.at.getTime() - b.at.getTime());
  const out = sorted.filter((m) => m.direction === "out" && m.status === "sent");
  const human = sorted.filter((m) => m.direction === "in" && m.replyClass && isHuman(m.replyClass));

  const contactedIds = new Set(out.map((m) => m.targetId));
  const repliedIds = new Set(human.filter((m) => contactedIds.has(m.targetId)).map((m) => m.targetId));

  // Time to the first answer, and which message it followed.
  const hours: number[] = [];
  const answeredAfter = new Map<string, number>();
  for (const id of repliedIds) {
    const firstOut = out.find((m) => m.targetId === id)!;
    const firstIn = human.find((m) => m.targetId === id && m.at >= firstOut.at);
    if (!firstIn) continue;
    hours.push((firstIn.at.getTime() - firstOut.at.getTime()) / 3_600_000);
    const before = out.filter((m) => m.targetId === id && m.at <= firstIn.at).at(-1)!;
    const label = stepLabel(before);
    answeredAfter.set(label, (answeredAfter.get(label) ?? 0) + 1);
  }
  hours.sort((a, b) => a - b);
  const median = hours.length ? (hours.length % 2 ? hours[(hours.length - 1) / 2]! : (hours[hours.length / 2 - 1]! + hours[hours.length / 2]!) / 2) : null;

  const sentPerStep = new Map<string, number>();
  for (const m of out) if (m.kind !== "reply") sentPerStep.set(stepLabel(m), (sentPerStep.get(stepLabel(m)) ?? 0) + 1);
  const byStep = [...sentPerStep.entries()]
    .sort(([a], [b]) => (a === "First message" ? -1 : b === "First message" ? 1 : a.localeCompare(b)))
    .map(([label, sent]) => ({ label, sent, answered: answeredAfter.get(label) ?? 0 }));

  const channels = [...new Set([...out.map((m) => m.channel), ...human.map((m) => m.channel)])];
  const byChannel = channels.map((channel) => {
    const outHere = out.filter((m) => m.channel === channel);
    const contacted = new Set(outHere.map((m) => m.targetId));
    return {
      channel,
      sent: outHere.length,
      contacted: contacted.size,
      replied: new Set(human.filter((m) => m.channel === channel && contacted.has(m.targetId)).map((m) => m.targetId)).size,
      delivered: receipts.filter((r) => r.channel === channel && r.type === "delivered").length,
      read: receipts.filter((r) => r.channel === channel && r.type === "opened").length,
      bounced: receipts.filter((r) => r.channel === channel && r.type === "bounced").length,
    };
  });

  // A "de nada" after a no is still a no: per target, the latest answer that says something.
  const answerOf = new Map<string, ReplyClass>();
  for (const m of human) if (m.replyClass !== "other" || !answerOf.has(m.targetId)) answerOf.set(m.targetId, m.replyClass!);
  const classCount = new Map<ReplyClass, number>();
  for (const cls of answerOf.values()) classCount.set(cls, (classCount.get(cls) ?? 0) + 1);

  return {
    targets: targets.length,
    byStage,
    contacted: contactedIds.size,
    replied: repliedIds.size,
    replyRate: contactedIds.size ? repliedIds.size / contactedIds.size : null,
    positive: byStage.engaged + byStage.meeting + byStage.won,
    medianHoursToReply: median,
    byChannel: byChannel.sort((a, b) => b.sent - a.sent),
    byStep,
    classes: [...classCount.entries()].map(([cls, n]) => ({ cls, n })).sort((a, b) => b.n - a.n || a.cls.localeCompare(b.cls)),
    objections: [...objectionsByTarget(human).entries()]
      .map(([id, ms]) => ({ target: name.get(id) ?? "?", texts: [...new Set(ms.map((m) => m.objection!))].reverse(), at: ms.at(-1)!.at }))
      .sort((a, b) => b.at.getTime() - a.at.getTime()),
  };
}

/** Replies with an objection, per target, oldest first. */
function objectionsByTarget(replies: StatsMessage[]): Map<string, StatsMessage[]> {
  const by = new Map<string, StatsMessage[]>();
  for (const m of replies) if (m.objection) by.set(m.targetId, [...(by.get(m.targetId) ?? []), m]);
  return by;
}
