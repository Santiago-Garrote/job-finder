import type { z } from "zod";

export interface GenerateObjectRequest<T extends z.ZodType> {
  system: string;
  prompt: string;
  schema: T;
  /** Identifier for the schema, used by providers that name their response format. */
  schemaName: string;
  maxTokens?: number;
}

/** Minimal surface every LLM backend implements: one prompt in, one validated object out. */
export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  generateObject<T extends z.ZodType>(req: GenerateObjectRequest<T>): Promise<z.infer<T>>;
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly provider: string,
    readonly reason: "refusal" | "truncated" | "invalid_output" | "config",
  ) {
    super(message);
    this.name = "LlmError";
  }
}
