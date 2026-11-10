import type { z } from "zod";

/** What a call is for. Each task gets its own ordered list of providers (see router.ts). */
export const LLM_TASKS = ["import", "extract", "tailor", "answer"] as const;
export type LlmTask = (typeof LLM_TASKS)[number];

export interface GenerateObjectRequest<T extends z.ZodType> {
  task: LlmTask;
  system: string;
  prompt: string;
  schema: T;
  /** Identifier for the schema, used by providers that name their response format. */
  schemaName: string;
  maxTokens?: number;
}

export interface LlmUsage {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  /**
   * The cost is what the call would cost at API prices, not money spent
   * (subscriptions via a CLI, free tiers).
   */
  costIsNominal?: boolean;
}

export interface LlmResponse<T> {
  object: T;
  /** Which provider/model actually answered (routers pick one of several). */
  provider: string;
  model: string;
  usage: LlmUsage;
}

/** Minimal surface every LLM backend implements: one prompt in, one validated object out. */
export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  generateObject<T extends z.ZodType>(req: GenerateObjectRequest<T>): Promise<LlmResponse<z.infer<T>>>;
}

export type LlmErrorReason =
  | "refusal"
  | "truncated"
  | "invalid_output"
  /** Quota or rate limit hit; worth trying again later. */
  | "rate_limited"
  /** Misconfigured: missing key, CLI not installed or not logged in. */
  | "config"
  /** Network/server failure. */
  | "unavailable";

export class LlmError extends Error {
  constructor(
    message: string,
    readonly provider: string,
    readonly reason: LlmErrorReason,
  ) {
    super(message);
    this.name = "LlmError";
  }
}
