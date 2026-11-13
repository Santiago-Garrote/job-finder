import { defaultLlmConfig, LlmConfig, type LlmCallRecord } from "@jf/core/llm";
import { eq } from "drizzle-orm";
import type { Db } from "./client.ts";
import { llmCall, setting } from "./schema.ts";

/** Stored provider/routing config, or the default derived from which keys are set. */
export async function getLlmConfig(db: Db, env = process.env): Promise<{ config: LlmConfig; isDefault: boolean }> {
  const [row] = await db.select().from(setting).where(eq(setting.key, "llm"));
  const parsed = LlmConfig.safeParse(row?.value);
  return parsed.success ? { config: parsed.data, isDefault: false } : { config: defaultLlmConfig(env), isDefault: true };
}

export async function setLlmConfig(db: Db, config: LlmConfig): Promise<void> {
  await db.insert(setting).values({ key: "llm", value: config }).onConflictDoUpdate({ target: setting.key, set: { value: config } });
}

export async function recordLlmCall(db: Db, r: LlmCallRecord): Promise<void> {
  await db.insert(llmCall).values({
    task: r.task,
    step: r.step,
    backend: r.backend,
    provider: r.provider,
    model: r.model,
    ok: r.ok,
    reason: r.reason,
    error: r.error,
    latencyMs: r.latencyMs,
    inputTokens: r.usage.inputTokens,
    outputTokens: r.usage.outputTokens,
    costUsd: r.usage.costUsd,
    costIsNominal: r.usage.costIsNominal ?? false,
  });
}
