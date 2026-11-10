import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import { LlmError, type GenerateObjectRequest, type LlmProvider } from "./types.ts";

export class AnthropicProvider implements LlmProvider {
  readonly name = "anthropic";
  private readonly client: Anthropic;

  constructor(
    readonly model = "claude-opus-5-5",
    client?: Anthropic,
  ) {
    this.client = client ?? new Anthropic();
  }

  async generateObject<T extends z.ZodType>(req: GenerateObjectRequest<T>): Promise<z.infer<T>> {
    const response = await this.client.messages.parse({
      model: this.model,
      max_tokens: req.maxTokens ?? 16000,
      system: req.system,
      messages: [{ role: "user", content: req.prompt }],
      output_config: { format: zodOutputFormat(req.schema) },
    });

    if (response.stop_reason === "refusal") {
      throw new LlmError(`refused: ${response.stop_details?.explanation ?? "no detail"}`, this.name, "refusal");
    }
    if (response.stop_reason === "max_tokens") {
      throw new LlmError("output truncated at max_tokens", this.name, "truncated");
    }
    if (response.parsed_output == null) {
      throw new LlmError("response did not match schema", this.name, "invalid_output");
    }
    return response.parsed_output as z.infer<T>;
  }
}
