import { AnthropicProvider } from "./anthropic.ts";
import { OpenAiCompatibleProvider } from "./openai.ts";
import { LlmError, type LlmProvider } from "./types.ts";

export * from "./types.ts";
export { AnthropicProvider, OpenAiCompatibleProvider };

/** Build the configured provider from env (LLM_PROVIDER, LLM_MODEL, plus provider-specific keys). */
export function providerFromEnv(env: Record<string, string | undefined> = process.env): LlmProvider {
  const kind = env.LLM_PROVIDER ?? "anthropic";
  switch (kind) {
    case "anthropic":
      return new AnthropicProvider(env.LLM_MODEL || undefined);
    case "openai":
      if (!env.LLM_MODEL) throw new LlmError("LLM_MODEL is required for openai provider", kind, "config");
      return new OpenAiCompatibleProvider(env.LLM_MODEL, {
        baseURL: env.OPENAI_BASE_URL || undefined,
        apiKey: env.OPENAI_API_KEY || undefined,
      });
    default:
      throw new LlmError(`unknown LLM_PROVIDER "${kind}"`, kind, "config");
  }
}
