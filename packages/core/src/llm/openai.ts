import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { z } from "zod";
import { imageData, LlmError, type GenerateObjectRequest, type LlmProvider, type LlmResponse } from "./types.ts";

export type JsonMode =
  /** Server enforces the schema (OpenAI, Gemini, OpenRouter models with `structured_outputs`). */
  | "json_schema"
  /** Server only guarantees JSON; the schema goes in the prompt and we validate. */
  | "json_object";

/**
 * Any OpenAI-compatible chat API: OpenAI, OpenRouter, Gemini, Groq, Ollama (`/v1`).
 * Output is always re-validated with zod because many models don't fully honour the
 * schema; one retry feeds the validation error back to the model.
 */
export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name: string;
  private readonly client: OpenAI;
  private readonly jsonMode: JsonMode;

  constructor(
    readonly model: string,
    opts: { baseURL?: string; apiKey?: string; name?: string; jsonMode?: JsonMode } = {},
  ) {
    this.name = opts.name ?? "openai";
    this.jsonMode = opts.jsonMode ?? "json_schema";
    // The SDK throws at construction without a key; local servers (Ollama) don't need one.
    this.client = new OpenAI({ baseURL: opts.baseURL, apiKey: opts.apiKey || "unused", maxRetries: 1 });
  }

  async generateObject<T extends z.ZodType>(req: GenerateObjectRequest<T>): Promise<LlmResponse<z.infer<T>>> {
    if (req.web) throw new LlmError("this provider can't search the web", this.name, "config");
    const system =
      this.jsonMode === "json_object"
        ? `${req.system}\n\nRespond with only a JSON object matching this JSON Schema:\n${JSON.stringify(z.toJSONSchema(req.schema))}`
        : req.system;
    const images = await Promise.all((req.images ?? []).map(imageData));
    const messages: OpenAI.ChatCompletionMessageParam[] = [
      { role: "system", content: system },
      {
        role: "user",
        content: images.length
          ? [
              ...images.map((i): OpenAI.ChatCompletionContentPartImage => ({ type: "image_url", image_url: { url: `data:${i.mediaType};base64,${i.base64}` } })),
              { type: "text", text: req.prompt },
            ]
          : req.prompt,
      },
    ];

    let inputTokens = 0;
    let outputTokens = 0;
    for (let attempt = 0; ; attempt++) {
      const completion = await this.complete(req, messages);
      inputTokens += completion.usage?.prompt_tokens ?? 0;
      outputTokens += completion.usage?.completion_tokens ?? 0;

      const choice = completion.choices[0];
      if (!choice) throw new LlmError("no choices returned", this.name, "invalid_output");
      if (choice.message.refusal) throw new LlmError(`refused: ${choice.message.refusal}`, this.name, "refusal");
      if (choice.finish_reason === "length") throw new LlmError("output truncated", this.name, "truncated");

      const content = choice.message.content ?? "";
      const problem = this.parse(req.schema, content);
      if (problem.ok) {
        return {
          object: problem.value,
          provider: this.name,
          model: completion.model || this.model,
          usage: { inputTokens, outputTokens },
        };
      }
      if (attempt >= 1) throw new LlmError(problem.error, this.name, "invalid_output");
      messages.push(
        { role: "assistant", content },
        { role: "user", content: `That response was invalid: ${problem.error}\nReply again with only the corrected JSON object.` },
      );
    }
  }

  private async complete(req: GenerateObjectRequest<z.ZodType>, messages: OpenAI.ChatCompletionMessageParam[]) {
    try {
      return await this.client.chat.completions.create({
        model: this.model,
        max_completion_tokens: req.maxTokens ?? 16000,
        messages,
        response_format:
          this.jsonMode === "json_schema"
            ? // The helper's types are pinned to openai's bundled zod; the runtime only needs a zod v4 schema.
              zodResponseFormat(req.schema as never, req.schemaName)
            : { type: "json_object" },
      });
    } catch (e) {
      if (e instanceof OpenAI.RateLimitError) throw new LlmError(e.message, this.name, "rate_limited");
      if (e instanceof OpenAI.AuthenticationError || e instanceof OpenAI.PermissionDeniedError) {
        throw new LlmError(e.message, this.name, "config");
      }
      if (e instanceof OpenAI.NotFoundError || e instanceof OpenAI.BadRequestError) {
        throw new LlmError(e.message, this.name, "config");
      }
      if (e instanceof OpenAI.APIError) throw new LlmError(e.message, this.name, "unavailable");
      throw e;
    }
  }

  private parse<T extends z.ZodType>(schema: T, content: string): { ok: true; value: z.infer<T> } | { ok: false; error: string } {
    // Some models wrap JSON in a ```json fence despite json mode.
    const text = content.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, "$1");
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return { ok: false, error: "response was not valid JSON" };
    }
    const parsed = schema.safeParse(raw);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: z.prettifyError(parsed.error) };
  }
}
