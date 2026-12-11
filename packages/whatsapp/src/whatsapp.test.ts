import { expect, it } from "vitest";
import { installScript, samePhone } from "./index.ts";

it("matches the same number written different ways", () => {
  expect(samePhone("5491131739239", "11 3173-9239")).toBe(true);
  expect(samePhone("+54 9 11 3173-9239", "WA 11-3173-9239")).toBe(true);
  expect(samePhone("5491131739239", "5491131739230")).toBe(false);
  expect(samePhone("123", "123")).toBe(false);
});

it("builds a page script that defines esbuild's helper", () => {
  // tsx and vitest add __name() to named functions; the page has none.
  const s = installScript("__b");
  expect(s.startsWith("(() => { const __name = (f) => f;")).toBe(true);
  expect(() => new Function(s)).not.toThrow();
});
