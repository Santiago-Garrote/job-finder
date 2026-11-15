"use server";

import { BackendConfig, createBackend, LlmConfig, LLM_TASKS, missingKey } from "@jf/core/llm";
import { SECRETS, setLlmConfig, setSecret, syncSecrets, type SecretName } from "@jf/db";
import { createNotifier } from "@jf/notify";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "./db";

export type SaveLlmResult = { ok: true } | { ok: false; error: string };

export async function saveLlmConfig(input: LlmConfig): Promise<SaveLlmResult> {
  const parsed = LlmConfig.safeParse(input);
  if (!parsed.success) return { ok: false, error: z.prettifyError(parsed.error) };
  const config = parsed.data;

  const ids = config.backends.map((b) => b.id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup) return { ok: false, error: `Two providers share the id "${dup}"` };
  for (const task of LLM_TASKS) {
    const unknown = config.routes[task].find((id) => !ids.includes(id));
    if (unknown) return { ok: false, error: `"${task}" uses "${unknown}", which isn't configured` };
    if (!config.routes[task].length) return { ok: false, error: `"${task}" needs at least one provider` };
  }
  await setLlmConfig(db, config);
  revalidatePath("/settings");
  return { ok: true };
}

export type TestResult = { ok: true; model: string; latencyMs: number } | { ok: false; error: string };

/** One tiny structured call against a single backend (not through the router, not logged). */
export async function testBackend(input: BackendConfig): Promise<TestResult> {
  const parsed = BackendConfig.safeParse(input);
  if (!parsed.success) return { ok: false, error: z.prettifyError(parsed.error) };
  const missing = missingKey(parsed.data, process.env);
  if (missing) return { ok: false, error: `${missing} is not set (Settings → Keys)` };

  const started = Date.now();
  try {
    const res = await createBackend(parsed.data, process.env).generateObject({
      task: "extract",
      step: "provider-test",
      system: "You are a connectivity check.",
      prompt: 'Return {"ok": true, "skill": "PostgreSQL"}.',
      schema: z.object({ ok: z.boolean(), skill: z.string() }),
      schemaName: "check",
      // Room for reasoning models that think before answering.
      maxTokens: 2000,
    });
    return { ok: true, model: res.model, latencyMs: Date.now() - started };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** A test message through every channel in NOTIFY, with each channel's result. */
export async function sendTestNotification() {
  const notifier = createNotifier(process.env.NOTIFY);
  if (!notifier.channels.length) return { ok: false as const, error: "NOTIFY isn't set in .env" };
  const results = await notifier.notify({
    event: "test",
    title: "job-finder test",
    message: "Notifications work. You'll get one when an application needs you or a company replies.",
    url: `${(process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}/applications`,
  });
  return { ok: true as const, results };
}

/** Save one key (encrypted under the master key), or clear it with null to fall back to .env. In use right away, web app and worker. */
export async function saveSecret(name: SecretName, value: string | null): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!SECRETS.some((s) => s.name === name)) return { ok: false, error: "Unknown key." };
  const v = value?.trim();
  if (value !== null && !v) return { ok: false, error: "Paste a value, or use Clear." };
  try {
    await setSecret(db, name, value === null ? null : v!);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  // The worker picks it up on its next tick; this process now.
  await syncSecrets(db);
  revalidatePath("/", "layout");
  return { ok: true };
}
