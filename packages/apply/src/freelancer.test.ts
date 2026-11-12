import { Profile } from "@jf/core";
import type { GenerateObjectRequest, LlmProvider } from "@jf/core/llm";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { decideBid, earnsPerHourUsd, floorUsd, proposalProblems, settleDecision } from "./freelancer.ts";

const proposal = "I'd build this as a small Next.js app with a typed API, tests for the payment flow, and a short handover. ".repeat(2);
const fixed = { kind: "fixed" as const, currency: "EUR", usdPerUnit: 1.1, budgetMin: 250, budgetMax: 750, floorUsd: 12.5 };

describe("floorUsd", () => {
  it("turns the search's minimum pay into USD per hour", () => {
    expect(floorUsd({ filters: { minPayUsd: 2000, minPayPer: "month" } })).toBe(12.5);
    expect(floorUsd({ filters: { minPayUsd: 30, minPayPer: "hour" } })).toBe(30);
    expect(floorUsd({ filters: { minPayUsd: 2000 } })).toBe(12.5);
    expect(floorUsd({ filters: {} })).toBeNull();
    expect(floorUsd(null)).toBeNull();
  });
});

describe("settleDecision", () => {
  it("bids when the price clears the floor for the estimated hours", () => {
    const b = settleDecision({ bid: true, reason: "fits", hours: 30, amount: 500, days: 7, proposal }, fixed);
    expect(b).toMatchObject({ decision: "bid", amount: 500, hours: 30, hourlyUsd: earnsPerHourUsd({ kind: "fixed", amount: 500, hours: 30 }, 1.1) });
    expect(b.hourlyUsd).toBeCloseTo(18.33, 2);
  });

  it("skips when the hours it needs make the pay fall under your minimum", () => {
    const b = settleDecision({ bid: true, reason: "fits", hours: 80, amount: 700, days: 14, proposal }, fixed);
    expect(b.decision).toBe("skip");
    expect(b.reason).toMatch(/Pays about \$9\.63\/h for the ~80 h it needs; your minimum is \$12\.5\/h/);
  });

  it("keeps the amount inside the client's budget", () => {
    expect(settleDecision({ bid: true, reason: "", hours: 10, amount: 2000, days: 5, proposal }, fixed).amount).toBe(750);
    expect(settleDecision({ bid: true, reason: "", hours: 10, amount: 100, days: 5, proposal }, fixed).amount).toBe(250);
  });

  it("hourly projects compare the rate itself", () => {
    const hourly = { ...fixed, kind: "hourly" as const, budgetMin: 10, budgetMax: 25 };
    expect(settleDecision({ bid: true, reason: "", hours: 40, amount: 20, days: 10, proposal }, hourly)).toMatchObject({ decision: "bid", hourlyUsd: 22 });
    expect(settleDecision({ bid: true, reason: "", hours: 40, amount: 10, days: 10, proposal }, hourly).decision).toBe("skip");
  });

  it("follows the AI's skip, and won't send a proposal too short for Freelancer.com", () => {
    expect(settleDecision({ bid: false, reason: "design work", hours: 5, amount: 300, days: 3, proposal: "" }, fixed)).toMatchObject({ decision: "skip", reason: "design work" });
    expect(settleDecision({ bid: true, reason: "", hours: 10, amount: 500, days: 3, proposal: "Hi, I can do it." }, fixed).decision).toBe("skip");
  });

  it("without a minimum, any price the AI picks within the budget goes", () => {
    expect(settleDecision({ bid: true, reason: "", hours: 100, amount: 300, days: 20, proposal }, { ...fixed, floorUsd: null }).decision).toBe("bid");
  });

  it("never bids nothing when there's no budget or minimum to hold the price up", () => {
    const open = { ...fixed, budgetMin: null, budgetMax: null, floorUsd: null };
    expect(settleDecision({ bid: true, reason: "", hours: 10, amount: 0, days: 5, proposal }, open).decision).toBe("skip");
  });
});

const profile = Profile.parse({
  basics: { name: "Ada Dev", headline: "Full-stack developer", email: "ada@example.com", summary: "Full-stack developer." },
  experiences: [
    {
      id: "acme",
      company: "Acme",
      title: "Full-stack Engineer",
      start: "2022-01",
      bullets: [{ id: "acme-1", text: "Built the checkout in Next.js with a typed API and Stripe payments", skills: ["Next.js", "Stripe"] }],
    },
  ],
  skills: [
    { id: "next", name: "Next.js" },
    { id: "ts", name: "TypeScript" },
    { id: "stripe", name: "Stripe" },
  ],
});

describe("proposalProblems", () => {
  it("names what the proposal claims beyond the profile", () => {
    const text = "I have 9 years of Laravel and Next.js behind me; I can deliver the 4 pages in 6 days.";
    expect(proposalProblems(profile, text, { terms: ["Laravel", "Next.js"], numbers: ["Build 4 pages", "6"] })).toEqual(["9", "Laravel"]);
    expect(proposalProblems(profile, "I built a Stripe checkout in Next.js at Acme; your 4 pages fit that well.", { terms: ["Next.js"], numbers: ["4"] })).toEqual([]);
  });
});

/** Answers each decision call with the next of `decisions`, and keeps the prompts it got. */
function fakeLlm(decisions: { bid: boolean; proposal: string }[]) {
  const prompts: string[] = [];
  const llm: LlmProvider = {
    name: "fake",
    model: "fake",
    async generateObject<T extends z.ZodType>(req: GenerateObjectRequest<T>) {
      prompts.push(req.prompt);
      const d = decisions[prompts.length - 1];
      if (!d) throw new Error("no more decisions");
      const object = { reason: "fits", hours: 20, amount: 500, days: 7, ...d };
      return { object: object as z.infer<T>, provider: "fake", model: "fake", usage: {} };
    },
  };
  return { llm, prompts };
}

describe("decideBid", () => {
  const honest = "I built a Stripe checkout in Next.js with a typed API at Acme, so a payments flow like yours is familiar ground. Which payment methods do you need?";
  const inflated = "I have 10 years of Laravel experience and built a Stripe checkout in Next.js; a payments flow like yours is familiar ground. Which methods do you need?";
  const input = (terms = ["Laravel", "Next.js"]) => ({ profile, prompt: "Project: Checkout", settle: { ...fixed, floorUsd: null }, terms, context: "Checkout for 4 pages" });

  it("bids with a proposal the profile backs", async () => {
    const { llm, prompts } = fakeLlm([{ bid: true, proposal: honest }]);
    expect(await decideBid(llm, input())).toMatchObject({ decision: "bid", proposal: honest });
    expect(prompts).toHaveLength(1);
  });

  it("writes it again, naming what it got wrong, and bids on the clean one", async () => {
    const { llm, prompts } = fakeLlm([
      { bid: true, proposal: inflated },
      { bid: true, proposal: honest },
    ]);
    expect(await decideBid(llm, input())).toMatchObject({ decision: "bid", proposal: honest });
    expect(prompts[1]).toMatch(/don't back: 10, Laravel/);
  });

  it("skips when the rewrite still claims too much", async () => {
    const { llm } = fakeLlm([
      { bid: true, proposal: inflated },
      { bid: true, proposal: inflated },
    ]);
    const b = await decideBid(llm, input());
    expect(b.decision).toBe("skip");
    expect(b.reason).toMatch(/doesn't back \(10, Laravel\)/);
  });

  it("a skip isn't checked or rewritten", async () => {
    const { llm, prompts } = fakeLlm([{ bid: false, proposal: "" }]);
    expect((await decideBid(llm, input())).decision).toBe("skip");
    expect(prompts).toHaveLength(1);
  });
});
