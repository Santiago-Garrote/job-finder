import { expect, it } from "vitest";
import { applyOverride, defaultLlmConfig } from "./config.ts";

it("an override routes every task to one backend with the chosen model", () => {
  const config = defaultLlmConfig({ OPENROUTER_API_KEY: "x" });
  const o = applyOverride(config, { backend: "claude", model: "opus" });
  expect(o.backends).toEqual([{ id: "claude", label: "Claude (subscription)", kind: "claude-cli", model: "opus" }]);
  expect(Object.values(o.routes)).toEqual([["claude"], ["claude"], ["claude"], ["claude"]]);
  expect(applyOverride(config, { backend: "claude", model: " " }).backends[0]!.model).toBe("sonnet");
  expect(() => applyOverride(config, { backend: "nope" })).toThrow(/isn't configured/);
});
