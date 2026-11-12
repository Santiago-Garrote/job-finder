"use server";

import { addPhoneNews, removePhone, startPhonePairing } from "@jf/db";
import { revalidatePath } from "next/cache";
import QRCode from "qrcode";
import { db } from "./db";
import { phoneUrl } from "./phone";

/**
 * A pairing code for a new phone, as a QR code its camera opens the app with. Valid 10
 * minutes; making another replaces it.
 */
export async function pairPhone() {
  const { code, expiresAt } = await startPhonePairing(db);
  const url = phoneUrl();
  const link = `jobfinder://pair?url=${encodeURIComponent(url)}&code=${code}`;
  const qr = await QRCode.toDataURL(link, { margin: 1, width: 240 });
  return { code, expiresAt, url, link, qr };
}

/** A test note on every paired phone (it gets it within a few seconds, if connected). */
export async function sendPhoneTest() {
  await addPhoneNews(db, { title: "job-finder test", body: "The phone app works. Reply to see your answer come back, or tap Got it." }, "test");
}

export async function unpairPhone(id: string) {
  await removePhone(db, id);
  revalidatePath("/settings");
}
