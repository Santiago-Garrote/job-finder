import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import type { Db } from "./client.ts";
import { setting } from "./schema.ts";

/**
 * The keys you can set in Settings → Keys instead of .env. Each is read from the
 * environment by the code that uses it; syncSecrets puts the ones saved in the app
 * there (they win over .env), so a new one works without a restart.
 */
export const SECRETS = [
  { name: "FREELANCER_TOKEN", label: "Freelancer.com token", hint: "Personal Access Token from accounts.freelancer.com/settings/develop. Lasts 30 days." },
  { name: "GMAIL_USER", label: "Gmail address", hint: "The inbox replies are read from and email applications are sent from.", plain: true },
  { name: "GMAIL_APP_PASSWORD", label: "Gmail app password", hint: "Needs 2-Step Verification; make one at myaccount.google.com/apppasswords." },
  { name: "OPENROUTER_API_KEY", label: "OpenRouter API key", hint: "openrouter.ai/keys" },
  { name: "GEMINI_API_KEY", label: "Gemini API key", hint: "aistudio.google.com" },
  { name: "ANTHROPIC_API_KEY", label: "Claude API key", hint: "console.anthropic.com. Not needed for the Claude subscription." },
  { name: "GITHUB_CLIENT_SECRET", label: "GitHub App client secret", hint: "Only for renewing expiring GitHub tokens." },
  { name: "GITHUB_TOKEN", label: "GitHub token", hint: "Any token, for more reads of public links when not connected." },
] as const;
export type SecretName = (typeof SECRETS)[number]["name"];
const NAMES = new Set<string>(SECRETS.map((s) => s.name));

/** One saved secret: AES-256-GCM under the master key, as base64 "iv.tag.data". */
interface Stored {
  v: string;
  /** What Settings shows: the last 4 characters (the whole value for plain ones). */
  hint: string;
  savedAt: string;
}

/**
 * The master key: 32 bytes, base64, from the file MASTER_KEY_FILE names (on the server,
 * decrypted there by agenix) or MASTER_KEY. Never shown or logged. Null without one:
 * keys then only come from .env.
 */
function masterKey(): Buffer | null {
  let raw = process.env.MASTER_KEY?.trim();
  if (!raw && process.env.MASTER_KEY_FILE) {
    try {
      raw = readFileSync(process.env.MASTER_KEY_FILE, "utf8").trim();
    } catch {
      return null;
    }
  }
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  return key.length === 32 ? key : null;
}

export const hasMasterKey = () => masterKey() !== null;

function encrypt(key: Buffer, value: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([c.update(value, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString("base64")).join(".");
}

function decrypt(key: Buffer, v: string): string | null {
  try {
    const [iv, tag, data] = v.split(".").map((p) => Buffer.from(p, "base64"));
    const d = createDecipheriv("aes-256-gcm", key, iv!);
    d.setAuthTag(tag!);
    return Buffer.concat([d.update(data!), d.final()]).toString("utf8");
  } catch {
    // Another master key, or tampered with.
    return null;
  }
}

async function readStored(db: Db): Promise<Record<string, Stored>> {
  const [row] = await db.select().from(setting).where(eq(setting.key, "secrets"));
  return (row?.value as Record<string, Stored> | undefined) ?? {};
}

/** Save one (encrypted), or clear it with null so .env's value is used again. */
export async function setSecret(db: Db, name: SecretName, value: string | null): Promise<void> {
  if (!NAMES.has(name)) throw new Error(`Unknown key ${name}.`);
  const stored = await readStored(db);
  if (value === null) delete stored[name];
  else {
    const key = masterKey();
    if (!key) throw new Error("There's no master key (MASTER_KEY_FILE or MASTER_KEY), so keys can't be saved here.");
    const plain = SECRETS.find((s) => s.name === name)!;
    stored[name] = { v: encrypt(key, value), hint: "plain" in plain ? value : value.slice(-4), savedAt: new Date().toISOString() };
  }
  await db.insert(setting).values({ key: "secrets", value: stored }).onConflictDoUpdate({ target: setting.key, set: { value: stored } });
}

/** .env's values, as they were before any saved one replaced them. */
let fromEnv: Map<string, string | undefined> | null = null;

/**
 * Put the saved keys in process.env (and .env's back where one was cleared). Returns the
 * names whose value changed, so a caller can restart what read one once (the inbox).
 */
export async function syncSecrets(db: Db): Promise<SecretName[]> {
  fromEnv ??= new Map(SECRETS.map((s) => [s.name, process.env[s.name]]));
  const stored = await readStored(db);
  const key = masterKey();
  const changed: SecretName[] = [];
  for (const { name } of SECRETS) {
    const saved = stored[name] && key ? decrypt(key, stored[name].v) : null;
    const value = saved ?? fromEnv.get(name);
    if (process.env[name] === value) continue;
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    changed.push(name);
  }
  return changed;
}

export interface SecretStatus {
  name: SecretName;
  label: string;
  hint: string;
  /** app: saved in Settings; env: from .env (or agenix); broken: saved under another master key. */
  source: "app" | "env" | "broken" | null;
  /** Last 4 characters (the whole value for plain ones); never the key. */
  shown: string | null;
  savedAt: string | null;
}

/** What Settings → Keys shows: where each key comes from, and its last characters. */
export async function secretStatus(db: Db): Promise<SecretStatus[]> {
  fromEnv ??= new Map(SECRETS.map((s) => [s.name, process.env[s.name]]));
  const stored = await readStored(db);
  const key = masterKey();
  return SECRETS.map((s) => {
    const saved = stored[s.name];
    const env = fromEnv!.get(s.name);
    const base = { name: s.name, label: s.label, hint: s.hint };
    if (saved && key && decrypt(key, saved.v) !== null) return { ...base, source: "app", shown: saved.hint, savedAt: saved.savedAt };
    if (saved) return { ...base, source: "broken", shown: null, savedAt: saved.savedAt };
    if (env) return { ...base, source: "env", shown: "plain" in s ? env : env.slice(-4), savedAt: null };
    return { ...base, source: null, shown: null, savedAt: null };
  });
}
