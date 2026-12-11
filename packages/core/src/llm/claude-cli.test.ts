import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import { ClaudeCliProvider } from "./claude-cli.ts";

/** A stand-in `claude` binary that prints a canned result. */
function fakeCli(output: object | string, exitCode = 0) {
  const dir = mkdtempSync(path.join(tmpdir(), "jf-fake-claude-"));
  const bin = path.join(dir, "claude");
  const body = typeof output === "string" ? output : JSON.stringify(output);
  writeFileSync(bin, `#!/bin/sh\ncat > /dev/null\ncat <<'JSON'\n${body}\nJSON\nexit ${exitCode}\n`);
  chmodSync(bin, 0o755);
  return bin;
}

const Schema = z.object({ name: z.string() });
const req = { task: "extract" as const, system: "s", prompt: "p", schema: Schema, schemaName: "x" };

it("returns the structured output with nominal cost", async () => {
  const bin = fakeCli({
    type: "result",
    subtype: "success",
    is_error: false,
    structured_output: { name: "Jane" },
    total_cost_usd: 0.0046,
    usage: { input_tokens: 2, output_tokens: 77, cache_creation_input_tokens: 960 },
    modelUsage: { "claude-sonnet-5-5": {} },
  });
  const res = await new ClaudeCliProvider("sonnet", { bin }).generateObject(req);
  expect(res).toEqual({
    object: { name: "Jane" },
    provider: "claude-cli",
    model: "claude-sonnet-5-5",
    usage: { inputTokens: 962, outputTokens: 77, costUsd: 0.0046, costIsNominal: true },
  });
});

it("classifies a usage-limit error as rate limited", async () => {
  const bin = fakeCli({ type: "result", subtype: "success", is_error: true, result: "Claude AI usage limit reached" });
  await expect(new ClaudeCliProvider("sonnet", { bin }).generateObject(req)).rejects.toMatchObject({ reason: "rate_limited" });
});

it("reports a missing binary as a config problem", async () => {
  await expect(new ClaudeCliProvider("sonnet", { bin: "/nonexistent/claude" }).generateObject(req)).rejects.toMatchObject({
    reason: "config",
  });
});

it("rejects output that doesn't match the schema", async () => {
  const bin = fakeCli({ type: "result", subtype: "success", is_error: false, structured_output: { nope: 1 } });
  await expect(new ClaudeCliProvider("sonnet", { bin }).generateObject(req)).rejects.toMatchObject({ reason: "invalid_output" });
});

it("gives a web call the web tools and nothing else", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "jf-fake-claude-"));
  const bin = path.join(dir, "claude");
  const argsFile = path.join(dir, "args");
  const ok = JSON.stringify({ type: "result", subtype: "success", is_error: false, structured_output: { name: "x" } });
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > ${argsFile}\ncat > /dev/null\ncat <<'JSON'\n${ok}\nJSON\n`);
  chmodSync(bin, 0o755);
  const { readFileSync } = await import("node:fs");
  const toolsOf = () => {
    const a = readFileSync(argsFile, "utf8").split("\n");
    return [a[a.indexOf("--tools") + 1], a.includes("--allowedTools") ? a[a.indexOf("--allowedTools") + 1] : null];
  };
  await new ClaudeCliProvider("sonnet", { bin }).generateObject({ ...req, web: true });
  expect(toolsOf()).toEqual(["WebSearch,WebFetch", "WebSearch,WebFetch"]);
  await new ClaudeCliProvider("sonnet", { bin }).generateObject(req);
  expect(toolsOf()).toEqual(["", null]);
});
