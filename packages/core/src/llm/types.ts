import type { z } from "zod";

/** What a call is for. Each task gets its own ordered list of providers (see router.ts). */
export const LLM_TASKS = ["import", "extract", "tailor", "answer"] as const;
export type LlmTask = (typeof LLM_TASKS)[number];

/**
 * What a call was for, finer than its task (which only picks providers): the usage table
 * in Settings adds up calls, tokens and cost per step.
 */
export const LLM_STEPS = {
  "read-offer": "Reading job offers",
  "tailor-cv": "Tailoring CVs",
  "answer-form": "Answering application forms",
  "navigate-site": "Finding the way through company sites",
  "check-page": "Checking pages after submitting",
  "apply-route": "Finding how to apply (outside LinkedIn)",
  "write-email": "Writing application emails",
  "draft-answer": "Write with AI (your questions)",
  "freelancer-bid": "Freelancer.com bids",
  "sort-mail": "Sorting your email",
  "import-cv": "Importing your CV",
  "github": "Projects from GitHub",
  "skill-categories": "Categorising skills",
  "draft-search": "Writing searches",
  "plan-searches": "Planning your searches (chat)",
  "outreach-write": "Writing outreach messages",
  "outreach-reply": "Answering outreach replies",
  "outreach-sort": "Sorting outreach replies",
  "outreach-find": "Finding outreach targets (web)",
  "provider-test": "Testing providers",
} as const;
export type LlmStep = keyof typeof LLM_STEPS;

export interface GenerateObjectRequest<T extends z.ZodType> {
  task: LlmTask;
  /** What it's for, for the usage table; the task's name when not given. */
  step?: LlmStep;
  system: string;
  prompt: string;
  schema: T;
  /**
   * Screenshots (PNG or JPEG files) to look at with the prompt. A provider whose model
   * can't see images fails the call, and the router tries the next one.
   */
  images?: string[];
  /** Identifier for the schema, used by providers that name their response format. */
  schemaName: string;
  maxTokens?: number;
  /**
   * The model may search and read the web for this call (finding targets). A provider
   * without web access fails it ("config"), and the router tries the next one.
   */
  web?: boolean;
  /** Longer than the provider's usual limit, for calls that browse. */
  timeoutMs?: number;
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

/** An image file as base64 with its media type, for providers that take images inline. */
export async function imageData(file: string): Promise<{ mediaType: "image/png" | "image/jpeg"; base64: string }> {
  const { readFile } = await import("node:fs/promises");
  return { mediaType: /\.jpe?g$/i.test(file) ? "image/jpeg" : "image/png", base64: (await readFile(file)).toString("base64") };
}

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
