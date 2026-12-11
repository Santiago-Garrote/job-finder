import { describe, expect, it } from "vitest";
import { campaignStats, type StatsMessage } from "./stats.ts";

const d = (day: number, h = 0) => new Date(2026, 11, day, h);
const msg = (m: Partial<StatsMessage> & Pick<StatsMessage, "targetId" | "direction" | "at">): StatsMessage => ({
  channel: "email",
  kind: m.direction === "in" ? "reply" : "first",
  step: 0,
  status: m.direction === "in" ? "received" : "sent",
  replyClass: null,
  objection: null,
  ...m,
});

describe("campaignStats", () => {
  const targets = [
    { id: "a", name: "Acme", stage: "engaged" as const },
    { id: "b", name: "Beta", stage: "lost" as const },
    { id: "c", name: "Gamma", stage: "contacted" as const },
    { id: "d", name: "Delta", stage: "new" as const },
  ];
  const messages = [
    msg({ targetId: "a", direction: "out", at: d(7, 10) }),
    msg({ targetId: "a", direction: "in", at: d(7, 14), replyClass: "interested" }),
    msg({ targetId: "b", direction: "out", at: d(7, 10) }),
    msg({ targetId: "b", direction: "in", at: d(7, 11), replyClass: "automatic" }),
    msg({ targetId: "b", direction: "out", at: d(11, 10), kind: "followup", step: 1 }),
    msg({ targetId: "b", direction: "in", at: d(11, 20), replyClass: "not_interested", objection: "built our own with AI" }),
    msg({ targetId: "b", direction: "in", at: d(11, 21), replyClass: "other" }),
    msg({ targetId: "c", direction: "out", at: d(7, 10), channel: "whatsapp" }),
    // A dry run isn't a send.
    msg({ targetId: "d", direction: "out", at: d(7, 10), status: "dry_run" }),
  ];

  it("counts the funnel, ignoring auto-replies and dry runs", () => {
    const s = campaignStats(targets, messages, [{ channel: "whatsapp", type: "opened" }]);
    expect(s).toMatchObject({ targets: 4, contacted: 3, replied: 2, positive: 1 });
    expect(s.replyRate).toBeCloseTo(2 / 3);
    // Acme answered in 4 h, Beta in 4 days 10 h (the auto-reply doesn't count): median of 4 and 106.
    expect(s.medianHoursToReply).toBe(55);
  });

  it("says which message got the answer", () => {
    const s = campaignStats(targets, messages, []);
    expect(s.byStep).toEqual([
      { label: "First message", sent: 3, answered: 1 },
      { label: "Follow-up 1", sent: 1, answered: 1 },
    ]);
  });

  it("counts one answer per target: its latest clear one", () => {
    const s = campaignStats(targets, [...messages, msg({ targetId: "c", direction: "in", at: d(8), channel: "whatsapp", replyClass: "other" })], []);
    expect(s.classes).toEqual([
      { cls: "interested", n: 1 },
      { cls: "not_interested", n: 1 },
      { cls: "other", n: 1 },
    ]);
  });

  it("splits by channel and keeps objections", () => {
    const s = campaignStats(targets, messages, [{ channel: "whatsapp", type: "opened" }]);
    expect(s.byChannel).toEqual([
      { channel: "email", sent: 3, contacted: 2, replied: 2, delivered: 0, read: 0, bounced: 0 },
      { channel: "whatsapp", sent: 1, contacted: 1, replied: 0, delivered: 0, read: 1, bounced: 0 },
    ]);
    expect(s.classes).toEqual([
      { cls: "interested", n: 1 },
      { cls: "not_interested", n: 1 },
    ]);
    expect(s.objections).toEqual([{ target: "Beta", texts: ["built our own with AI"], at: d(11, 20) }]);
  });
});
