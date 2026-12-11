import type { LlmProvider } from "@jf/core/llm";
import { profile, type Db } from "@jf/db";
import { draftFirsts, planFollowUps } from "./pipeline.ts";
import { emailSender, recoverInterrupted, sendNext, type Senders } from "./send.ts";

export * from "./check.ts";
export * from "./classify.ts";
export * from "./find.ts";
export * from "./inbound.ts";
export * from "./pipeline.ts";
export * from "./send.ts";
export * from "./stages.ts";
export * from "./stats.ts";
export * from "./targets.ts";
export * from "./whatsapp.ts";
export * from "./write.ts";

/** The channels that can send by themselves today. LinkedIn, forms and WhatsApp are written for you to send. */
export const SENDERS: Senders = { email: emailSender };

/** Your name, from the profile (the sender of every message). */
export async function senderName(db: Db): Promise<string> {
  const [p] = await db.select({ data: profile.data }).from(profile);
  return p?.data.basics.name?.trim() || "Me";
}

/**
 * One worker tick of outreach: settle interrupted sends, write first messages and due
 * follow-ups (a few per tick: each is an AI call), then send the next message that's due.
 * Replies don't come through here: the inbox watcher hands them over as they arrive.
 */
export async function runOutreach(db: Db, llm: LlmProvider, opts: { log: (m: string) => void; senders?: Senders }): Promise<boolean> {
  const senders = opts.senders ?? SENDERS;
  const name = await senderName(db);
  await recoverInterrupted(db, { senders, log: opts.log });
  const drafted = (await draftFirsts(db, llm, { senderName: name, log: opts.log })) + (await planFollowUps(db, llm, { senderName: name, log: opts.log }));
  const sent = await sendNext(db, { senders, senderName: name, log: opts.log });
  return drafted > 0 || sent;
}
