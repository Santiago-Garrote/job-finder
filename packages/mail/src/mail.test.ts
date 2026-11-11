import { describe, expect, it } from "vitest";
import { classifyByRules, isCandidate, mentions } from "./classify.ts";
import { matchApplication, type ApplicationRef } from "./match.ts";

const mail = (subject: string, text = "", fromAddress = "no-reply@us.greenhouse-mail.io", fromName?: string) => ({ subject, text, fromAddress, fromName });

describe("classify", () => {
  it.each([
    ["Thank you for applying to Sezzle!", "", "received"],
    ["Santiago, your application was sent to Sezzle", "", "received"],
    ["Your application was viewed by Sezzle", "", "viewed"],
    ["Gracias por postularte a Mercado Libre", "Recibimos tu postulación.", "received"],
    ["Update on your application", "Unfortunately, we have decided to move forward with other candidates.", "rejected"],
    ["Novedades sobre tu postulación", "Lamentablemente no vamos a avanzar con tu perfil en esta oportunidad.", "rejected"],
    ["Next steps: interview with Sezzle", "Please book a time using calendly.com/sezzle", "interview"],
    ["Coordinemos una entrevista", "", "interview"],
    ["Your coding challenge", "Complete the HackerRank assessment within 5 days.", "assessment"],
    ["Offer letter", "We are pleased to extend you an offer for the role.", "offer"],
  ])("%s → %s", (subject, text, kind) => {
    expect(classifyByRules(mail(subject, text))).toBe(kind);
  });

  it("a rejection wins over the thank-you that comes with it", () => {
    expect(classifyByRules(mail("Thank you for your application", "Thank you for applying. Unfortunately we won't be moving forward."))).toBe("rejected");
  });

  it("leaves unclear emails for the AI", () => {
    expect(classifyByRules(mail("A quick update", "We wanted to share some news about the role."))).toBeNull();
  });
});

describe("which emails are looked at", () => {
  const companies = ["Sezzle", "Mercado Libre"];
  it("hiring systems and LinkedIn job notifications always", () => {
    expect(isCandidate({ fromAddress: "no-reply@us.greenhouse-mail.io", subject: "Hi" }, companies)).toBe(true);
    expect(isCandidate({ fromAddress: "jobs-noreply@linkedin.com", subject: "Your application was viewed" }, companies)).toBe(true);
  });
  it("other senders only when they name a company you applied to, about a job", () => {
    expect(isCandidate({ fromAddress: "talent@sezzle.com", fromName: "Sezzle Talent", subject: "Your application" }, companies)).toBe(true);
    expect(isCandidate({ fromAddress: "news@sezzle.com", fromName: "Sezzle", subject: "Spring sale!" }, companies)).toBe(false);
    expect(isCandidate({ fromAddress: "friend@gmail.com", subject: "Lunch on Friday?" }, companies)).toBe(false);
  });
  it("names match whole words, accents ignored", () => {
    expect(mentions("Equipo de Selección — Mercado Libre", "mercado libre")).toBe(true);
    expect(mentions("Sezzled again", "Sezzle")).toBe(false);
  });
});

describe("matching an email to an application", () => {
  const at = (d: string) => new Date(d);
  const apps: ApplicationRef[] = [
    { id: "sezzle", company: "Sezzle", title: "Software Engineer II (Argentina)", applyUrl: null, appliedAt: at("2026-11-10") },
    { id: "meli", company: "Mercado Libre", title: "Backend Developer", applyUrl: "https://job-boards.greenhouse.io/mercadolibre/jobs/1", appliedAt: at("2026-11-01") },
  ];

  it("by the company in the sender or subject", () => {
    expect(matchApplication(mail("Your application was viewed by Sezzle", "", "jobs-noreply@linkedin.com"), apps)?.id).toBe("sezzle");
  });
  it("by the hiring-system board in a link", () => {
    expect(matchApplication(mail("Thanks for applying", "Track it at https://job-boards.greenhouse.io/mercadolibre/jobs/1"), apps)?.id).toBe("meli");
  });
  it("not when several companies are only named in the body (a job alert)", () => {
    expect(matchApplication(mail("New jobs for you", "Sezzle is hiring. Mercado Libre is hiring.", "alerts@jobsite.com"), apps)).toBeNull();
  });
  it("the job title breaks a tie between two applications to the same company", () => {
    const two = [...apps, { id: "sezzle-2", company: "Sezzle", title: "Data Engineer", applyUrl: null, appliedAt: at("2026-11-11") }];
    expect(matchApplication(mail("Sezzle: Software Engineer II (Argentina)", "Thanks for applying"), two)?.id).toBe("sezzle");
  });
});
