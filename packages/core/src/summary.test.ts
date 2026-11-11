import { describe, expect, it } from "vitest";
import { formatDailySummary, type DaySummary } from "./summary.ts";

const day = (over: Partial<DaySummary> = {}): DaySummary => ({
  sent: 0,
  attempts: 0,
  cap: 15,
  replies: {},
  needYou: 0,
  needYouToday: 0,
  found: 0,
  matched: 0,
  queued: 0,
  ...over,
});

describe("formatDailySummary", () => {
  it("a busy day: sent, replies by kind (offers first), what needs you, what was found", () => {
    const s = formatDailySummary(
      day({ sent: 12, attempts: 15, replies: { rejected: 1, interview: 2 }, needYou: 3, needYouToday: 1, found: 20, matched: 6, queued: 30 }),
    );
    expect(s.title).toBe("Today: 12 applications sent · 3 replies · 3 need you");
    expect(s.message).toBe(
      [
        "Sent 12 of 15 attempts (daily cap 15).",
        "Replies: 2 interview invites, 1 rejection.",
        "3 applications waiting for you (1 new today).",
        "Found 20 new jobs, 6 match; 30 in the queue.",
      ].join("\n"),
    );
    expect(s.priority).toBe("default");
  });

  it("a quiet day still says so, at low priority", () => {
    const s = formatDailySummary(day({ found: 1, matched: 1 }));
    expect(s.title).toBe("Today: 0 applications sent");
    expect(s.message).toContain("No replies from companies today.");
    expect(s.message).toContain("Nothing waiting for you.");
    expect(s.message).toContain("Found 1 new job, 1 matches; 0 in the queue.");
    expect(s.priority).toBe("low");
  });

  it("singulars", () => {
    const s = formatDailySummary(day({ sent: 1, attempts: 1, replies: { offer: 1 }, needYou: 1 }));
    expect(s.title).toBe("Today: 1 application sent · 1 reply · 1 needs you");
    expect(s.message).toContain("Replies: 1 offer.");
    expect(s.message).toContain("1 application waiting for you.");
  });
});
