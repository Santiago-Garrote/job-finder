import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { LlmError, type GenerateObjectRequest, type LlmProvider, type LlmResponse } from "./types.ts";

/**
 * Claude through the Claude Code CLI (`claude -p`), authenticated with the user's own
 * Pro/Max subscription. For personal use on your own machine only. A subscription
 * can't be used to serve other people's requests.
 *
 * Runs with no tools, no settings, no MCP servers and no saved session, from an
 * empty directory, so only our prompt reaches the model. A web call (`web`) may use
 * WebSearch and WebFetch, nothing else. With images, they're copied into
 * a fresh directory of their own and the model may use the Read tool there, to see them.
 */
export class ClaudeCliProvider implements LlmProvider {
  readonly name = "claude-cli";
  private readonly bin: string;
  private readonly timeoutMs: number;

  constructor(
    /** CLI model alias ("sonnet", "opus", "haiku") or a full model id. */
    readonly model = "sonnet",
    opts: { bin?: string; timeoutMs?: number } = {},
  ) {
    this.bin = opts.bin ?? "claude";
    this.timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  }

  async generateObject<T extends z.ZodType>(req: GenerateObjectRequest<T>): Promise<LlmResponse<z.infer<T>>> {
    const args = [
      "-p",
      "--output-format", "json",
      "--json-schema", JSON.stringify(cliSchema(req.schema)),
      "--system-prompt", req.system,
      "--model", this.model,
      // Web calls get the two read-only web tools and nothing else (no files, no shell).
      ...(req.web
        ? ["--tools", "WebSearch,WebFetch", "--allowedTools", "WebSearch,WebFetch"]
        : req.images?.length
          ? ["--tools", "Read", "--allowedTools", "Read"]
          : ["--tools", ""]),
      "--no-session-persistence",
      "--setting-sources", "",
      "--strict-mcp-config",
    ];
    let cwd: string | undefined;
    let prompt = req.prompt;
    if (req.images?.length) {
      cwd = mkdtempSync(path.join(tmpdir(), "jf-claude-img-"));
      const names = req.images.map((file, i) => {
        const name = `image-${i + 1}${path.extname(file) || ".png"}`;
        copyFileSync(file, path.join(cwd!, name));
        return name;
      });
      prompt = `Look at ${names.length === 1 ? "this image" : "these images"} first, with the Read tool: ${names.map((n) => path.join(cwd!, n)).join(", ")}\n\n${prompt}`;
    }
    let result;
    try {
      result = await this.run(args, prompt, cwd, Math.max(this.timeoutMs, req.timeoutMs ?? 0));
    } finally {
      if (cwd) rmSync(cwd, { recursive: true, force: true });
    }
    const { stdout, stderr, code } = result;

    let out: CliResult;
    try {
      out = CliResult.parse(JSON.parse(stdout));
    } catch {
      const detail = (stderr || stdout).trim().slice(0, 500) || `exit code ${code}`;
      throw new LlmError(`claude CLI failed: ${detail}`, this.name, classify(detail));
    }
    if (out.is_error || out.subtype !== "success") {
      const detail = out.result ?? out.subtype;
      throw new LlmError(`claude CLI error: ${detail}`, this.name, classify(detail));
    }

    const parsed = req.schema.safeParse(out.structured_output);
    if (!parsed.success) {
      throw new LlmError(`schema mismatch: ${z.prettifyError(parsed.error)}`, this.name, "invalid_output");
    }
    const u = out.usage;
    return {
      object: parsed.data,
      provider: this.name,
      model: Object.keys(out.modelUsage ?? {})[0] ?? this.model,
      usage: {
        inputTokens: u && u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
        outputTokens: u?.output_tokens,
        costUsd: out.total_cost_usd,
        costIsNominal: true,
      },
    };
  }

  private run(args: string[], input: string, cwd = emptyDir(), timeoutMs = this.timeoutMs): Promise<{ stdout: string; stderr: string; code: number | null }> {
    // An API key in the environment would take precedence over the subscription login.
    const { ANTHROPIC_API_KEY: _key, CLAUDECODE: _nested, ...env } = process.env;
    return new Promise((resolve, reject) => {
      const child = spawn(this.bin, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new LlmError(`claude CLI timed out after ${timeoutMs / 1000}s`, this.name, "unavailable"));
      }, timeoutMs);
      child.stdout.on("data", (d: Buffer) => (stdout += d));
      child.stderr.on("data", (d: Buffer) => (stderr += d));
      child.on("error", (e: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(
          new LlmError(
            e.code === "ENOENT" ? `"${this.bin}" not found; install Claude Code and run \`claude\` once to log in` : e.message,
            this.name,
            e.code === "ENOENT" ? "config" : "unavailable",
          ),
        );
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ stdout, stderr, code });
      });
      child.stdin.end(input);
    });
  }
}

const CliResult = z.object({
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  total_cost_usd: z.number().optional(),
  usage: z
    .object({
      input_tokens: z.number(),
      output_tokens: z.number(),
      cache_creation_input_tokens: z.number().optional(),
      cache_read_input_tokens: z.number().optional(),
    })
    .optional(),
  modelUsage: z.record(z.string(), z.unknown()).optional(),
});
type CliResult = z.infer<typeof CliResult>;

function classify(message: string) {
  if (/usage limit|rate.?limit|limit reached|429|overloaded/i.test(message)) return "rate_limited" as const;
  if (/log ?in|logged|auth|credential|api key/i.test(message)) return "config" as const;
  return "unavailable" as const;
}

let dir: string | undefined;
/** Empty working directory so no CLAUDE.md or project settings are picked up. */
function emptyDir() {
  return (dir ??= mkdtempSync(path.join(tmpdir(), "jf-claude-")));
}

/** The CLI's validator rejects zod's `$schema: draft 2020-12` marker; the rest is plain JSON Schema. */
function cliSchema(schema: z.ZodType) {
  const { $schema: _, ...rest } = z.toJSONSchema(schema);
  return rest;
}
