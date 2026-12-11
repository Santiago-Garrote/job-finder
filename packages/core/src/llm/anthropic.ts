import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import { imageData, LlmError, type GenerateObjectRequest, type LlmProvider, type LlmResponse } from "./types.ts";

/** Claude through the API (needs an API key; for a Pro/Max subscription use ClaudeCliProvider). */
export class AnthropicProvider implements LlmProvider {
  readonly name = "anthropic";
  private readonly client: Anthropic;

  constructor(
    readonly model = "claude-opus-5-5",
    opts: { apiKey?: string; client?: Anthropic } = {},
  ) {
    this.client = opts.client ?? new Anthropic({ apiKey: opts.apiKey });
  }

  async generateObject<T extends z.ZodType>(req: GenerateObjectRequest<T>): Promise<LlmResponse<z.infer<T>>> {
    if (req.web) throw new LlmError("this provider can't search the web", this.name, "config");
    const images = await Promise.all((req.images ?? []).map(imageData));
    const content: Anthropic.ContentBlockParam[] = [
      ...images.map((i): Anthropic.ImageBlockParam => ({ type: "image", source: { type: "base64", media_type: i.mediaType, data: i.base64 } })),
      { type: "text", text: req.prompt },
    ];
    let response;
    try {
      response = await this.client.messages.parse({
        model: this.model,
        max_tokens: req.maxTokens ?? 16000,
        system: req.system,
        messages: [{ role: "user", content: images.length ? content : req.prompt }],
        output_config: { format: zodOutputFormat(req.schema) },
      });
    } catch (e) {
      if (e instanceof Anthropic.RateLimitError) throw new LlmError(e.message, this.name, "rate_limited");
      if (e instanceof Anthropic.AuthenticationError) throw new LlmError(e.message, this.name, "config");
      if (e instanceof Anthropic.APIError) throw new LlmError(e.message, this.name, "unavailable");
      throw e;
    }

    if (response.stop_reason === "refusal") {
      throw new LlmError(`refused: ${response.stop_details?.explanation ?? "no detail"}`, this.name, "refusal");
    }
    if (response.stop_reason === "max_tokens") {
      throw new LlmError("output truncated at max_tokens", this.name, "truncated");
    }
    if (response.parsed_output == null) {
      throw new LlmError("response did not match schema", this.name, "invalid_output");
    }
    return {
      object: response.parsed_output as z.infer<T>,
      provider: this.name,
      model: response.model,
      usage: { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens },
    };
  }
}
