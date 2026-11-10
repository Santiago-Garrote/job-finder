import "server-only";
import { buildRouter, type RunOverride } from "@jf/core/llm";
import { getLlmConfig, recordLlmCall } from "@jf/db";
import { connection } from "next/server";
import type { LlmChoice, RunEvent } from "@/lib/run-events";
import { db } from "./db";

/**
 * The configured router. Every attempt is written to llm_call and, when `emit` is
 * given, reported live. `override` pins one provider/model for this run.
 */
export async function getLlm(opts: { override?: RunOverride; emit?: (e: RunEvent) => void } = {}) {
  const { config } = await getLlmConfig(db);
  const label = (id: string) => config.backends.find((b) => b.id === id)?.label ?? id;
  const emit = opts.emit ?? (() => {});
  return buildRouter(
    config,
    process.env,
    {
      onAttempt: (a) => emit({ type: "attempt", task: a.task, backend: a.backend, label: label(a.backend), model: a.model }),
      onSkip: (s) => emit({ type: "skipped", backend: s.backend, label: label(s.backend), until: s.until }),
      onCall: async (r) => {
        emit(
          r.ok
            ? { type: "attempt_ok", backend: r.backend, label: label(r.backend), model: r.model, latencyMs: r.latencyMs }
            : {
                type: "attempt_failed",
                backend: r.backend,
                label: label(r.backend),
                reason: r.reason ?? "unavailable",
                error: r.error ?? "",
                latencyMs: r.latencyMs,
              },
        );
        // Logging must never break the actual request.
        await recordLlmCall(db, r).catch((e) => console.error("llm_call insert failed", e));
      },
    },
    opts.override,
  );
}

/** The model picker's "provider" and "model" fields; empty provider = automatic routing. */
export function overrideFrom(formData: FormData): RunOverride | undefined {
  const backend = String(formData.get("llmBackend") ?? "").trim();
  if (!backend) return undefined;
  return { backend, model: String(formData.get("llmModel") ?? "").trim() || undefined };
}

export async function loadLlmChoices(): Promise<{ choices: LlmChoice[]; routes: Record<string, string[]> }> {
  await connection();
  const { config } = await getLlmConfig(db);
  const label = (id: string) => config.backends.find((b) => b.id === id)?.label ?? id;
  return {
    choices: config.backends.map((b) => ({ id: b.id, label: b.label, kind: b.kind, model: b.model })),
    routes: Object.fromEntries(Object.entries(config.routes).map(([task, ids]) => [task, ids.map(label)])),
  };
}
