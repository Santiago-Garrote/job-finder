import { describe, expect, it } from "vitest";
import { checkMessage } from "./check.ts";
import { classifyByRules, ownText } from "./classify.ts";
import { pickContact, dedupKey, parseTargets } from "./targets.ts";
import { notifiesYou, stageAfterReply } from "./stages.ts";
import { inWindow, nextSendSlot } from "./send.ts";

const facts = "Tablero is a dashboard for clinics. Price: 49 USD per month. Clients: Clinica Sur. Demo: https://tablero.app/demo";
const about = "Acme Dental, 3 clinics in Rosario. Contact: Laura Gómez, operations.";

describe("checkMessage", () => {
  it("passes a short, specific message backed by the facts", () => {
    const text = "Hi Laura,\n\nI built Tablero, a dashboard for clinics like Acme Dental. It costs 49 USD per month and Clinica Sur uses it.\n\nWould a 15 minute call next week work?";
    expect(checkMessage(text, { kind: "first", facts, about })).toEqual([]);
  });

  it("flags made-up numbers, clients and links", () => {
    const text = "Hi Laura,\n\nTablero saved Clinica Norte 40% of admin time. See https://tablero.app/case-study";
    const kinds = checkMessage(text, { kind: "first", facts, about }).map((i) => `${i.kind}:${i.detail}`);
    expect(kinds.some((k) => k.startsWith("new_number") && k.includes("40"))).toBe(true);
    expect(kinds.some((k) => k.startsWith("new_name") && k.includes("Norte"))).toBe(true);
    expect(kinds.some((k) => k.startsWith("new_name") && k.includes("case-study"))).toBe(true);
  });

  it("flags semicolons, filler, placeholders and tracking", () => {
    const text = "Hi [First Name],\n\nI hope this email finds you well; I saw you opened my last email.";
    const kinds = checkMessage(text, { kind: "first", facts, about }).map((i) => i.kind);
    expect(kinds).toEqual(expect.arrayContaining(["semicolon", "filler", "placeholder", "reveals_tracking"]));
  });

  it("asks follow-ups for a way out", () => {
    const without = "Hi Laura, just checking if you saw my note about Tablero.";
    const withOut = "Hi Laura, just checking if you saw my note about Tablero. If it's not for you, tell me and I'll stop writing.";
    expect(checkMessage(without, { kind: "followup", facts, about }).map((i) => i.kind)).toContain("no_way_out");
    expect(checkMessage(withOut, { kind: "followup", facts, about })).toEqual([]);
  });
});

describe("classifyByRules", () => {
  it("knows bounces, auto-replies and opt-outs", () => {
    expect(classifyByRules({ fromAddress: "mailer-daemon@googlemail.com", subject: "Delivery Status Notification (Failure)", text: "" })).toBe("bounce");
    expect(classifyByRules({ fromAddress: "a@b.com", subject: "Respuesta automática: Tablero", text: "" })).toBe("automatic");
    expect(classifyByRules({ fromAddress: "a@b.com", subject: "Re: Tablero", text: "Please remove me from your list." })).toBe("opt_out");
    expect(classifyByRules({ fromAddress: "a@b.com", subject: "Re: Tablero", text: "Sounds good, tell me more" })).toBeNull();
  });

  it("ignores opt-out words in the quoted original", () => {
    const text = "Interesting, what does it cost?\n\nOn Mon, 7 Dec 2026 at 10:00, Santi <s@x.com> wrote:\n> If it's not for you, tell me to stop emailing and I will.";
    expect(ownText(text)).toBe("Interesting, what does it cost?");
    expect(ownText("Por nada Santiago!\n\nEl mié, 9 de dic de 2026, 12:21, Santiago Garrote <\nsantiagogarrote2005@gmail.com> escribió:\n\n> gracias")).toBe("Por nada Santiago!");
    expect(ownText("Buenas tardes, si nos interesa.\nSaludos DANIEL\n\nDe: Santiago Garrote <s@gmail.com>\nEnviado: lunes\nAsunto: Informes")).toBe("Buenas tardes, si nos interesa.\nSaludos DANIEL");
    expect(classifyByRules({ fromAddress: "a@b.com", subject: "Re: Tablero", text })).toBeNull();
  });
});

describe("stages", () => {
  it("moves forward on replies and ends on a no", () => {
    expect(stageAfterReply("contacted", "interested")).toBe("engaged");
    expect(stageAfterReply("meeting", "question")).toBe("meeting");
    expect(stageAfterReply("engaged", "meeting")).toBe("meeting");
    expect(stageAfterReply("meeting", "not_interested")).toBe("lost");
    expect(stageAfterReply("won", "opt_out")).toBe("won");
    expect(stageAfterReply("contacted", "automatic")).toBe("contacted");
  });

  it("tells you about changes, not the first send", () => {
    expect(notifiesYou("new", "contacted")).toBe(false);
    expect(notifiesYou("contacted", "engaged")).toBe(true);
    expect(notifiesYou("engaged", "engaged")).toBe(false);
  });
});

describe("targets", () => {
  it("dedups by domain, then email, then name", () => {
    expect(dedupKey({ name: "Acme", website: "https://www.acme.com/about" })).toBe("acme.com");
    expect(dedupKey({ name: "Acme", email: "Laura@Acme.com" })).toBe("laura@acme.com");
    expect(dedupKey({ name: "  Acme  Dental " })).toBe("acme dental");
  });

  it("reads pasted CSV with a header row", () => {
    const rows = parseTargets('name,website,email,person,notes\nAcme Dental,acme.com,laura@acme.com,Laura Gómez,"3 clinics, Rosario"\n\nBeta,,,,');
    expect(rows).toEqual([
      { name: "Acme Dental", website: "acme.com", email: "laura@acme.com", person: "Laura Gómez", notes: "3 clinics, Rosario" },
      { name: "Beta" },
    ]);
  });

  it("picks the best working contact, falling back across channels", () => {
    const channels = { email: { mode: "auto" as const, dailyCap: 10, gapMinutes: 5 }, linkedin: { mode: "draft" as const, dailyCap: 5, gapMinutes: 5 } };
    const points = [
      { id: "1", channel: "email" as const, status: "bounced" as const, priority: 0 },
      { id: "2", channel: "email" as const, status: "unverified" as const, priority: 1 },
      { id: "3", channel: "linkedin" as const, status: "verified" as const, priority: 0 },
    ];
    expect(pickContact(points, channels)?.id).toBe("2");
    // Auto mode only sends to verified points; an unverified email still gets a draft (chosen after verified ones).
    expect(pickContact(points, channels, { verifiedOnly: true })?.id).toBe("3");
    expect(pickContact([points[0]!], channels)).toBeNull();
  });
});

describe("send window", () => {
  const w = { fromHour: 9, toHour: 18, weekdaysOnly: true };
  it("only sends on weekdays within the hours", () => {
    expect(inWindow(new Date(2026, 11, 10, 10), w)).toBe(true); // Thursday 10:00
    expect(inWindow(new Date(2026, 11, 10, 19), w)).toBe(false);
    expect(inWindow(new Date(2026, 11, 12, 10), w)).toBe(false); // Saturday
  });
  it("finds the next slot", () => {
    expect(nextSendSlot(new Date(2026, 11, 11, 20), w)).toEqual(new Date(2026, 11, 14, 9)); // Fri evening → Mon 9:00
    expect(nextSendSlot(new Date(2026, 11, 10, 7), w)).toEqual(new Date(2026, 11, 10, 9));
  });
});

describe("campaign steps", () => {
  it("puts each target in one step", async () => {
    const { campaignStep, nextFollowUpAt } = await import("./stages.ts");
    expect(campaignStep({ stage: "lost", verified: true, pending: 1 })).toBe("closed");
    expect(campaignStep({ stage: "engaged", verified: true, pending: 1 })).toBe("talking");
    expect(campaignStep({ stage: "contacted", verified: true, pending: 1 })).toBe("send");
    expect(campaignStep({ stage: "new", verified: false, pending: 0 })).toBe("verify");
    expect(campaignStep({ stage: "new", verified: true, pending: 0 })).toBe("send");
    expect(campaignStep({ stage: "contacted", verified: true, pending: 0 })).toBe("waiting");
    const sent = new Date(2026, 11, 7);
    expect(nextFollowUpAt(sent, 0, [4, 9])).toEqual(new Date(2026, 11, 11));
    expect(nextFollowUpAt(sent, 2, [4, 9])).toBeNull();
  });
});
