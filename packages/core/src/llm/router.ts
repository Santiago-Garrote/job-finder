import type { z } from "zod";
import {
  LlmError,
  type GenerateObjectRequest,
  type LlmErrorReason,
  type LlmProvider,
  type LlmResponse,
  type LlmStep,
  type LlmTask,
  type LlmUsage,
} from "./types.ts";

export interface LlmCallRecord {
  task: LlmTask;
  step?: LlmStep;
  /** Backend id from the config, e.g. "claude". */
  backend: string;
  provider: string;
  model: string;
  ok: boolean;
  reason?: LlmErrorReason;
  error?: string;
  latencyMs: number;
  usage: LlmUsage;
}

/** Progress callbacks, for the usage log and live status in the UI. All optional. */
export interface RouterHooks {
  /** A backend is about to be called. */
  onAttempt?: (a: { task: LlmTask; backend: string; model: string }) => void;
  /** A backend was skipped because it's cooling down after a rate limit. */
  onSkip?: (s: { task: LlmTask; backend: string; until: number }) => void;
  /** A call finished, successfully or not. */
  onCall?: (record: LlmCallRecord) => void | Promise<void>;
}

/** How long a backend is skipped after hitting a rate/usage limit. */
const COOLDOWN_MS = 15 * 60_000;

/** Process-wide, so routers rebuilt per request still remember which backends are cooling down. */
const cooldowns = new Map<string, number>();

/**
 * Tries each backend configured for the request's task, in order, until one
 * succeeds. Rate-limited backends are skipped for a while.
 */
export class LlmRouter implements LlmProvider {
  readonly name = "router";
  readonly model = "routed";

  constructor(
    private readonly backends: ReadonlyMap<string, LlmProvider>,
    private readonly routes: Readonly<Record<LlmTask, readonly string[]>>,
    private readonly hooks: RouterHooks = {},
    private readonly now: () => number = Date.now,
  ) {}

  async generateObject<T extends z.ZodType>(req: GenerateObjectRequest<T>): Promise<LlmResponse<z.infer<T>>> {
    const failures: string[] = [];
    let lastReason: LlmErrorReason = "config";

    for (const id of this.routes[req.task]) {
      const backend = this.backends.get(id);
      if (!backend) {
        failures.push(`${id}: not configured`);
        continue;
      }
      const until = cooldowns.get(id) ?? 0;
      if (until > this.now()) {
        this.hooks.onSkip?.({ task: req.task, backend: id, until });
        failures.push(`${id}: rate limited, retrying after ${new Date(until).toLocaleTimeString()}`);
        lastReason = "rate_limited";
        continue;
      }

      this.hooks.onAttempt?.({ task: req.task, backend: id, model: backend.model });
      const started = this.now();
      try {
        const res = await backend.generateObject(req);
        await this.hooks.onCall?.({ task: req.task, step: req.step, backend: id, provider: res.provider, model: res.model, ok: true, latencyMs: this.now() - started, usage: res.usage });
        return res;
      } catch (e) {
        const reason: LlmErrorReason = e instanceof LlmError ? e.reason : "unavailable";
        const message = e instanceof Error ? e.message : String(e);
        await this.hooks.onCall?.({
          task: req.task,
          step: req.step,
          backend: id,
          provider: backend.name,
          model: backend.model,
          ok: false,
          reason,
          error: message.slice(0, 1000),
          latencyMs: this.now() - started,
          usage: {},
        });
        if (reason === "rate_limited") cooldowns.set(id, this.now() + COOLDOWN_MS);
        failures.push(`${id}: ${message}`);
        lastReason = reason;
      }
    }
    throw new LlmError(
      failures.length ? `No provider could handle "${req.task}":\n${failures.join("\n")}` : `No providers configured for "${req.task}"`,
      this.name,
      lastReason,
    );
  }
}

/** Test hook. */
export function resetCooldowns() {
  cooldowns.clear();
}
