import { z } from "zod";
import { AnthropicProvider } from "./anthropic.ts";
import { ClaudeCliProvider } from "./claude-cli.ts";
import { OpenAiCompatibleProvider } from "./openai.ts";
import { LlmRouter, type RouterHooks } from "./router.ts";
import { LlmError, type LlmProvider, type LlmTask } from "./types.ts";

const Id = z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, digits and dashes");

/** One configured LLM backend. API keys are never stored, only the env var that holds them. */
export const BackendConfig = z.discriminatedUnion("kind", [
  z.object({
    id: Id,
    label: z.string().min(1),
    kind: z.literal("claude-cli"),
    model: z.string().min(1).default("sonnet"),
  }),
  z.object({
    id: Id,
    label: z.string().min(1),
    kind: z.literal("anthropic"),
    model: z.string().min(1),
    apiKeyEnv: z.string().default("ANTHROPIC_API_KEY"),
  }),
  z.object({
    id: Id,
    label: z.string().min(1),
    kind: z.literal("openai-compatible"),
    model: z.string().min(1),
    baseURL: z.url().optional(),
    apiKeyEnv: z.string().optional(),
    jsonMode: z.enum(["json_schema", "json_object"]).default("json_schema"),
  }),
]);
export type BackendConfig = z.infer<typeof BackendConfig>;

export const LlmConfig = z.object({
  backends: z.array(BackendConfig),
  routes: z.object({
    import: z.array(z.string()),
    extract: z.array(z.string()),
    tailor: z.array(z.string()),
    answer: z.array(z.string()),
  }),
});
export type LlmConfig = z.infer<typeof LlmConfig>;

export const TASK_INFO: Record<LlmTask, { label: string; hint: string }> = {
  import: { label: "Import CV", hint: "Transcribes your CV into the profile. Rare, needs accuracy." },
  extract: { label: "Read job offers", hint: "Pulls requirements out of each posting. Frequent and easy: a good fit for free models." },
  tailor: { label: "Tailor CV", hint: "Picks and rephrases your bullets per job. Use the best model you have." },
  answer: { label: "Answer forms", hint: "Matches application questions to your saved answers. Mistakes are visible to employers." },
};

export interface Preset {
  name: string;
  backend: BackendConfig;
  /** Shown in settings: cost, limits, privacy. */
  note: string;
  /** Where to get a key / how to set it up. */
  setup: string;
}

export const PRESETS: Preset[] = [
  {
    name: "Claude subscription (Claude Code CLI)",
    backend: { id: "claude", label: "Claude (subscription)", kind: "claude-cli", model: "sonnet" },
    note: "Uses your Claude Pro/Max plan through the `claude` CLI: no API key, no per-call cost, but counts against your plan's usage limits. Personal use only.",
    setup: "Install Claude Code on the machine running job-finder and run `claude` once to log in.",
  },
  {
    name: "OpenRouter (free models)",
    backend: {
      id: "openrouter",
      label: "OpenRouter free",
      kind: "openai-compatible",
      model: "openrouter/free",
      baseURL: "https://openrouter.ai/api/v1",
      apiKeyEnv: "OPENROUTER_API_KEY",
      jsonMode: "json_schema",
    },
    note: "`openrouter/free` routes to whichever free model is available. Free models have low daily request caps, and some free providers log prompts, which here include your CV.",
    setup: "Create a key at openrouter.ai/keys and set OPENROUTER_API_KEY in .env.",
  },
  {
    name: "Google Gemini",
    backend: {
      id: "gemini",
      label: "Gemini",
      kind: "openai-compatible",
      model: "gemini-flash-latest",
      baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
      apiKeyEnv: "GEMINI_API_KEY",
      jsonMode: "json_schema",
    },
    note: "Has a free tier, but on it Google may use your prompts (your CV) to improve its products. The paid tier doesn't.",
    setup: "Create a key at aistudio.google.com and set GEMINI_API_KEY in .env.",
  },
  {
    name: "Anthropic API",
    backend: { id: "anthropic", label: "Claude API", kind: "anthropic", model: "claude-opus-5-5", apiKeyEnv: "ANTHROPIC_API_KEY" },
    note: "Pay per token. The most reliable structured output.",
    setup: "Create a key at platform.claude.com and set ANTHROPIC_API_KEY in .env.",
  },
  {
    name: "Ollama (local)",
    backend: {
      id: "ollama",
      label: "Ollama",
      kind: "openai-compatible",
      model: "qwen3:14b",
      baseURL: "http://localhost:11434/v1",
      jsonMode: "json_schema",
    },
    note: "Free and private, runs on your own hardware. Quality depends on the model you pull.",
    setup: "Run Ollama and `ollama pull` the model.",
  },
];

/** Sensible starting point: the subscription for quality work, OpenRouter free for the frequent easy task. */
export function defaultLlmConfig(env: Record<string, string | undefined>): LlmConfig {
  const pick = (id: string) => PRESETS.find((p) => p.backend.id === id)!.backend;
  const backends: BackendConfig[] = [pick("claude")];
  if (env.OPENROUTER_API_KEY) backends.push(pick("openrouter"));
  if (env.ANTHROPIC_API_KEY) backends.push(pick("anthropic"));
  const ids = backends.map((b) => b.id);
  const cheapFirst = [...ids.filter((id) => id === "openrouter"), ...ids.filter((id) => id !== "openrouter")];
  return { backends, routes: { import: ids, extract: cheapFirst, tailor: ids, answer: ids } };
}

export function createBackend(b: BackendConfig, env: Record<string, string | undefined>): LlmProvider {
  switch (b.kind) {
    case "claude-cli":
      return new ClaudeCliProvider(b.model);
    case "anthropic":
      return new AnthropicProvider(b.model, { apiKey: env[b.apiKeyEnv] });
    case "openai-compatible":
      return new OpenAiCompatibleProvider(b.model, {
        name: b.id,
        baseURL: b.baseURL,
        apiKey: b.apiKeyEnv ? env[b.apiKeyEnv] : undefined,
        jsonMode: b.jsonMode,
      });
  }
}

/** Env var a backend needs that isn't set, if any. */
export function missingKey(b: BackendConfig, env: Record<string, string | undefined>): string | null {
  const name = b.kind === "claude-cli" ? undefined : b.apiKeyEnv;
  return name && !env[name] ? name : null;
}

/** Use one backend (optionally with another model) for every task of a single run. */
export interface RunOverride {
  backend: string;
  model?: string;
}

/** The config with every task routed to just the override's backend. No fallback: you asked for that one. */
export function applyOverride(config: LlmConfig, override: RunOverride): LlmConfig {
  const backend = config.backends.find((b) => b.id === override.backend);
  if (!backend) throw new LlmError(`Provider "${override.backend}" isn't configured`, "router", "config");
  const only = [override.backend];
  return {
    backends: [{ ...backend, model: override.model?.trim() || backend.model }],
    routes: { import: only, extract: only, tailor: only, answer: only },
  };
}

export function buildRouter(
  config: LlmConfig,
  env: Record<string, string | undefined>,
  hooks: RouterHooks = {},
  override?: RunOverride,
): LlmRouter {
  const effective = override ? applyOverride(config, override) : config;
  const backends = new Map(
    effective.backends.map((b): [string, LlmProvider] => {
      const missing = missingKey(b, env);
      return [b.id, missing ? new MissingKeyProvider(b.id, b.model, missing) : createBackend(b, env)];
    }),
  );
  return new LlmRouter(backends, effective.routes, hooks);
}
/** Stands in for a backend whose API key isn't set, so the router reports it instead of crashing. */
class MissingKeyProvider implements LlmProvider {
  constructor(
    readonly name: string,
    readonly model: string,
    private readonly envVar: string,
  ) {}
  generateObject(): never {
    throw new LlmError(`${this.envVar} is not set`, this.name, "config");
  }
}
