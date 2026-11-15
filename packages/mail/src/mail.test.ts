import { describe, expect, it } from "vitest";
import { classifyByRules, coreName, fromCompany, isCandidate, mentions, namedIn } from "./classify.ts";
import { linkedInTitle } from "./process.ts";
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

describe("emails from the inbox that were missed", () => {
  it("rejections worded without 'unfortunately'", () => {
    expect(
      classifyByRules(
        mail(
          "Thank you for your job application!",
          "We appreciate your interest and effort in applying on the Middle Java Engineer position at Avenga. After careful review, we regret to inform you that your application has not been selected for further consideration.",
        ),
      ),
    ).toBe("rejected");
  });
  it("confirmations in other wordings and languages", () => {
    expect(classifyByRules(mail("We have received your application!", "We have successfully received your application for the Middle Java Engineer position."))).toBe("received");
    expect(classifyByRules(mail("Solicitud de trabajo recibida", ""))).toBe("received");
    expect(classifyByRules(mail("Grazie per la tua candidatura con Grafton", ""))).toBe("received");
    expect(classifyByRules(mail("Santiago, se ha enviado tu solicitud a Nortal", "", "jobs-noreply@linkedin.com"))).toBe("received");
  });
  it("a company named by its core name, or by the sender's domain", () => {
    const companies = ["Grafton Recruitment", "INDI Staffing Services"];
    expect(isCandidate({ fromAddress: "notify@mygrafton.com", subject: "Grazie per la tua candidatura con Grafton" }, companies)).toBe(true);
    expect(isCandidate({ fromAddress: "margareth.almeida@indistaffingservices.com", subject: "Solicitud de trabajo recibida" }, companies)).toBe(true);
    expect(isCandidate({ fromAddress: "applications@bairesdev.com", subject: "BairesDev | Santiago, completa tus tests para destacar" }, [])).toBe(true);
    expect(coreName("Logical Wings Infoweb Private Limited | Enterprise Software Development")).toBe("Logical Wings Infoweb");
    expect(fromCompany("someone@gmail.com", "Gmail Recruitment Ltd")).toBe(true);
    expect(fromCompany("someone@gmail.com", "Sezzle")).toBe(false);
  });
  it("LinkedIn's own emails by the job id in their links", () => {
    const at = new Date("2026-11-12");
    const two: ApplicationRef[] = [
      { id: "a", company: "Paystand", title: "Junior Fullstack Engineer", appliedAt: at, linkedinId: "4489143349" },
      { id: "b", company: "Paystand", title: "Junior Fullstack Engineer", appliedAt: at, linkedinId: "4489135967" },
    ];
    const text = "Se ha enviado tu solicitud a Paystand. Ver anuncio de empleo: https://www.linkedin.com/comm/jobs/view/4489135967/?trackingId=x";
    expect(matchApplication(mail("Santiago, se ha enviado tu solicitud a Paystand", text, "jobs-noreply@linkedin.com"), two)?.id).toBe("b");
  });
  it("the job title in LinkedIn's sent email", () => {
    expect(linkedInTitle("Se ha enviado tu solicitud a Nortal.\n\n(1608) Forward Deployed Engineer\nNortal\nBuenos Aires", "Nortal")).toBe("(1608) Forward Deployed Engineer");
    expect(linkedInTitle("Se ha enviado tu solicitud a Sezzle. Software Engineer II (Argentina) Sezzle Buenos Aires Ver anuncio", "Sezzle")).toBe("Software Engineer II (Argentina)");
  });
});

describe("emails wrongly matched in the rescan", () => {
  const at = new Date("2026-11-12");
  const apps: ApplicationRef[] = [
    { id: "personal", company: "Personal", title: "Sr Software Developer", appliedAt: at, sent: false },
    { id: "alignerr", company: "Alignerr", title: "Software Engineer", appliedAt: at, sent: true },
    { id: "jobgether", company: "Jobgether", title: "Java Fullstack Software Engineer", appliedAt: at, sent: true },
  ];
  it("a one-word company only as a name, not as a common word", () => {
    expect(matchApplication(mail("La Segunda Seguros CLSG busca personal para un puesto de En remoto", "", "jobs-noreply@linkedin.com"), apps)).toBeNull();
    expect(namedIn("Your application to Personal", "Personal")).toBe(true);
    expect(namedIn("Gracias por postularte a SEIDOR", "Seidor")).toBe(true);
  });
  it("LinkedIn emails by their subject, not the similar jobs below or the newsletter's author", () => {
    expect(matchApplication(mail("Santiago, solicita ya el empleo de Desarrollador en Gusanito Lector", "Empleos similares: Alignerr está contratando", "jobs-noreply@linkedin.com"), apps)).toBeNull();
    expect(matchApplication(mail("Why Do Recruiters Ghost Candidates After 40?", "", "newsletters-noreply@linkedin.com", "Jobgether a través de LinkedIn"), apps)).toBeNull();
  });
});
