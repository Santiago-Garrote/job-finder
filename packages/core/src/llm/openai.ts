import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import type { z } from "zod";
import { LlmError, type GenerateObjectRequest, type LlmProvider } from "./types.ts";

/**
 * Any OpenAI-compatible chat API: OpenAI itself, Ollama (`/v1`), OpenRouter, LM Studio.
 * Output is re-validated with zod because local models don't always honour the schema.
 */
export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name: string;
  private readonly client: OpenAI;

  constructor(
    readonly model: string,
    opts: { baseURL?: string; apiKey?: string; name?: string } = {},
  ) {
    this.name = opts.name ?? "openai";
    this.client = new OpenAI({ baseURL: opts.baseURL, apiKey: opts.apiKey });
  }

  async generateObject<T extends z.ZodType>(req: GenerateObjectRequest<T>): Promise<z.infer<T>> {
    const completion = await this.client.chat.completions.create({
      model: this.model,
      max_completion_tokens: req.maxTokens ?? 16000,
      messages: [
        { role: "system", content: req.system },
        { role: "user", content: req.prompt },
      ],
      // The helper's types are pinned to openai's bundled zod; the runtime only needs a zod v4 schema.
      response_format: zodResponseFormat(req.schema as never, req.schemaName),
    });

    const choice = completion.choices[0];
    if (!choice) throw new LlmError("no choices returned", this.name, "invalid_output");
    if (choice.message.refusal) throw new LlmError(`refused: ${choice.message.refusal}`, this.name, "refusal");
    if (choice.finish_reason === "length") throw new LlmError("output truncated", this.name, "truncated");

    let raw: unknown;
    try {
      raw = JSON.parse(choice.message.content ?? "");
    } catch {
      throw new LlmError("response was not JSON", this.name, "invalid_output");
    }
    const parsed = req.schema.safeParse(raw);
    if (!parsed.success) throw new LlmError(`schema mismatch: ${parsed.error.message}`, this.name, "invalid_output");
    return parsed.data;
  }
}
