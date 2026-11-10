import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { LlmRouter, resetCooldowns, type LlmCallRecord } from "./router.ts";
import { LlmError, type LlmErrorReason, type LlmProvider } from "./types.ts";

const Schema = z.object({ ok: z.boolean() });
const req = { task: "tailor" as const, system: "s", prompt: "p", schema: Schema, schemaName: "x" };

function fake(name: string, fail?: LlmErrorReason): LlmProvider & { calls: number } {
  return {
    name,
    model: `${name}-model`,
    calls: 0,
    async generateObject() {
      this.calls++;
      if (fail) throw new LlmError(`${name} failed`, name, fail);
      return { object: { ok: true }, provider: name, model: `${name}-model`, usage: { inputTokens: 1 } } as never;
    },
  };
}

const routes = (ids: string[]) => ({ import: ids, extract: ids, tailor: ids, answer: ids });

afterEach(resetCooldowns);

describe("LlmRouter", () => {
  it("falls through failing backends and logs every attempt", async () => {
    const log: LlmCallRecord[] = [];
    const a = fake("a", "unavailable");
    const b = fake("b");
    const router = new LlmRouter(new Map([["a", a], ["b", b]]), routes(["a", "b"]), { onCall: (r) => void log.push(r) });
    const res = await router.generateObject(req);
    expect(res.provider).toBe("b");
    expect(log.map((r) => [r.backend, r.ok, r.reason])).toEqual([["a", false, "unavailable"], ["b", true, undefined]]);
  });

  it("skips a rate-limited backend until its cooldown passes", async () => {
    let now = 0;
    const a = fake("a", "rate_limited");
    const b = fake("b");
    const router = new LlmRouter(new Map([["a", a], ["b", b]]), routes(["a", "b"]), {}, () => now);
    await router.generateObject(req);
    await router.generateObject(req);
    expect(a.calls).toBe(1);
    now += 16 * 60_000;
    await router.generateObject(req);
    expect(a.calls).toBe(2);
  });

  it("uses the route for the request's task", async () => {
    const a = fake("a");
    const b = fake("b");
    const router = new LlmRouter(new Map([["a", a], ["b", b]]), { ...routes(["a"]), extract: ["b"] });
    expect((await router.generateObject({ ...req, task: "extract" })).provider).toBe("b");
  });

  it("explains every failure when nothing works", async () => {
    const router = new LlmRouter(new Map([["a", fake("a", "config")]]), routes(["a", "ghost"]));
    await expect(router.generateObject(req)).rejects.toThrow(/a: a failed\nghost: not configured/);
  });
});

it("reports attempts and cooldown skips as they happen", async () => {
  const events: string[] = [];
  const hooks = {
    onAttempt: (a: { backend: string }) => void events.push(`try ${a.backend}`),
    onSkip: (s: { backend: string }) => void events.push(`skip ${s.backend}`),
  };
  const router = new LlmRouter(new Map([["a", fake("a", "rate_limited")], ["b", fake("b")]]), routes(["a", "b"]), hooks);
  await router.generateObject(req);
  await router.generateObject(req);
  expect(events).toEqual(["try a", "try b", "skip a", "try b"]);
});
