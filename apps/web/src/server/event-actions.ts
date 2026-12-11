"use server";

import { applicationEvent, applicationEventType, confirmSubmitted, mailMessage } from "@jf/db";
import { addEmailEvent } from "@jf/mail";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "./db";

const EventType = z.enum(applicationEventType.enumValues);

/** Something that happened that no email captured (a call, an interview date, a note). */
export async function addManualEvent(input: { applicationId: string; type: string; note: string; at: string }) {
  const type = EventType.parse(input.type);
  const at = input.at ? new Date(input.at) : new Date();
  if (Number.isNaN(at.getTime())) return { ok: false as const, error: "That date isn't valid." };
  await db.insert(applicationEvent).values({ applicationId: input.applicationId, type, note: input.note.trim() || null, at, source: "manual" });
  revalidatePath("/applications", "layout");
  revalidatePath("/hunts", "layout");
  return { ok: true as const };
}

export async function deleteEvent(id: string) {
  await db.delete(applicationEvent).where(eq(applicationEvent.id, id));
  revalidatePath("/applications", "layout");
  revalidatePath("/hunts", "layout");
}

/**
 * An email the watcher couldn't place: you say which application it's about (and what it
 * says). An application whose submit was never confirmed counts as sent from then on.
 */
export async function assignMail(input: { mailId: string; applicationId: string; kind: string }) {
  const kind = EventType.parse(input.kind);
  const [mail] = await db
    .update(mailMessage)
    .set({ applicationId: input.applicationId, kind, state: "matched", classifiedBy: "manual" })
    .where(eq(mailMessage.id, input.mailId))
    .returning();
  if (!mail) return;
  await addEmailEvent(db, mail.id, input.applicationId, kind, mail.subject, mail.receivedAt);
  await confirmSubmitted(db, input.applicationId, "you");
  revalidatePath("/applications", "layout");
  revalidatePath("/hunts", "layout");
}

/** Not about an application after all. */
export async function ignoreMail(mailId: string) {
  await db.update(mailMessage).set({ state: "ignored" }).where(eq(mailMessage.id, mailId));
  revalidatePath("/applications", "layout");
  revalidatePath("/hunts", "layout");
}
