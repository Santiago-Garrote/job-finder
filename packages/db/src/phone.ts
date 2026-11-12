/**
 * The phone companion's records: pairing, paired phones, and the news notes kept for
 * them. The phone server (@jf/phone) and Settings → Phone both go through these.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { desc, eq, gte, lt } from "drizzle-orm";
import type { Db } from "./client.ts";
import { phoneDevice, phoneNews, setting, type PhoneNewsContent } from "./schema.ts";

const PAIRING_KEY = "phonePairing";
const PAIRING_MS = 10 * 60_000;
/** Wrong codes before the current one stops working (a fresh one is a click away). */
const PAIRING_TRIES = 5;
/** Without an O, 0, I or 1: read off a screen and typed, now and then. */
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const NEWS_DAYS = 7;

export interface PhonePairing {
  code: string;
  expiresAt: string;
  failures: number;
}

/** sha256 of a device token, hex: all that's stored of it. */
export const hashPhoneToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** A fresh pairing code, valid 10 minutes; it replaces any earlier one. */
export async function startPhonePairing(db: Db, now = new Date()): Promise<PhonePairing> {
  const code = Array.from({ length: 8 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join("");
  const value: PhonePairing = { code, expiresAt: new Date(now.getTime() + PAIRING_MS).toISOString(), failures: 0 };
  await db.insert(setting).values({ key: PAIRING_KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value } });
  return value;
}

const sameCode = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * A phone sent a pairing code: when it's the current one, a new device and its token
 * (returned this once). The code is used up either way after too many wrong tries.
 */
export async function pairPhone(db: Db, code: string, name: string, now = new Date()): Promise<{ id: string; token: string } | null> {
  const [row] = await db.select().from(setting).where(eq(setting.key, PAIRING_KEY));
  const pairing = row?.value as PhonePairing | undefined;
  if (!pairing || new Date(pairing.expiresAt) <= now) return null;
  if (!sameCode(code.trim().toUpperCase(), pairing.code)) {
    const failures = pairing.failures + 1;
    if (failures >= PAIRING_TRIES) await db.delete(setting).where(eq(setting.key, PAIRING_KEY));
    else await db.update(setting).set({ value: { ...pairing, failures } }).where(eq(setting.key, PAIRING_KEY));
    return null;
  }
  await db.delete(setting).where(eq(setting.key, PAIRING_KEY));
  const token = randomBytes(32).toString("base64url");
  const [device] = await db
    .insert(phoneDevice)
    .values({ name: name.trim().slice(0, 80) || "Phone", tokenHash: hashPhoneToken(token), lastSeenAt: now })
    .returning({ id: phoneDevice.id });
  return { id: device!.id, token };
}

/** The device a bearer token belongs to, or null (unknown or removed). */
export async function phoneByToken(db: Db, token: string) {
  const [row] = await db.select({ id: phoneDevice.id, name: phoneDevice.name }).from(phoneDevice).where(eq(phoneDevice.tokenHash, hashPhoneToken(token)));
  return row ?? null;
}

export async function touchPhone(db: Db, id: string, at = new Date()) {
  await db.update(phoneDevice).set({ lastSeenAt: at }).where(eq(phoneDevice.id, id));
}

export async function listPhones(db: Db) {
  return db
    .select({ id: phoneDevice.id, name: phoneDevice.name, createdAt: phoneDevice.createdAt, lastSeenAt: phoneDevice.lastSeenAt })
    .from(phoneDevice)
    .orderBy(desc(phoneDevice.createdAt));
}

/** Unpair: its token stops working, and the phone server drops its socket at the next ping. */
export async function removePhone(db: Db, id: string) {
  await db.delete(phoneDevice).where(eq(phoneDevice.id, id));
}

export async function hasPhones(db: Db): Promise<boolean> {
  return (await db.select({ id: phoneDevice.id }).from(phoneDevice).limit(1)).length > 0;
}

/** A news or test note for the phones; they get it within a few seconds. */
export async function addPhoneNews(db: Db, note: PhoneNewsContent, kind: "news" | "test" = "news") {
  const [row] = await db.insert(phoneNews).values({ kind, note }).returning({ id: phoneNews.id });
  return row!.id;
}

/** News from the last 7 days, oldest first. */
export async function listPhoneNews(db: Db, now = new Date()) {
  const since = new Date(now.getTime() - NEWS_DAYS * 86_400_000);
  return db.select().from(phoneNews).where(gte(phoneNews.createdAt, since)).orderBy(phoneNews.createdAt);
}

export async function getPhoneNews(db: Db, id: string) {
  const [row] = await db.select().from(phoneNews).where(eq(phoneNews.id, id));
  return row ?? null;
}

export async function updatePhoneNews(db: Db, id: string, note: PhoneNewsContent): Promise<boolean> {
  return (await db.update(phoneNews).set({ note }).where(eq(phoneNews.id, id)).returning({ id: phoneNews.id })).length > 0;
}

export async function dismissPhoneNews(db: Db, id: string): Promise<boolean> {
  return (await db.delete(phoneNews).where(eq(phoneNews.id, id)).returning({ id: phoneNews.id })).length > 0;
}

/** News older than a week goes. */
export async function prunePhoneNews(db: Db, now = new Date()) {
  await db.delete(phoneNews).where(lt(phoneNews.createdAt, new Date(now.getTime() - NEWS_DAYS * 86_400_000)));
}
