import { mentions, type MailText } from "./classify.ts";

export interface ApplicationRef {
  id: string;
  company: string;
  title: string;
  /** The company's application page; its hiring-system slug often appears in their emails. */
  applyUrl?: string | null;
  /** Most recent first wins a tie between applications to the same company. */
  appliedAt: Date;
}

/** The hiring-system slug in an application URL (job-boards.greenhouse.io/<slug>, jobs.lever.co/<slug>…). */
function boardSlug(url?: string | null): string | null {
  const m = url?.match(/(?:greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com)\/(?:embed\/job_app\?for=)?([\w-]+)/i);
  return m?.[1] ?? null;
}

/**
 * The application an email is about, or null when it can't be told confidently.
 * The company has to be named in the sender or subject (strong), or in the body (weak,
 * only if no other company is); the job title or board slug breaks ties within a company.
 */
export function matchApplication(mail: MailText, apps: ApplicationRef[]): { id: string; by: string } | null {
  const head = `${mail.fromName ?? ""} ${mail.fromAddress.split("@")[1] ?? ""} ${mail.subject}`;
  const body = mail.text;
  const scored = apps
    .map((a) => {
      const slug = boardSlug(a.applyUrl);
      const inHead = mentions(head, a.company) || (!!slug && head.toLowerCase().includes(slug.toLowerCase()));
      const inBody = mentions(body, a.company) || (!!slug && body.toLowerCase().includes(`/${slug.toLowerCase()}`));
      const titled = mentions(`${mail.subject}\n${body}`, a.title);
      return { a, score: (inHead ? 4 : 0) + (inBody ? 2 : 0) + (titled ? 1 : 0), inHead, inBody };
    })
    .filter((s) => s.inHead || s.inBody);
  if (!scored.length) return null;

  const companies = new Set(scored.map((s) => s.a.company.toLowerCase()));
  // Several companies named only in the body (a newsletter, a job alert): too ambiguous.
  if (companies.size > 1 && !scored.some((s) => s.inHead)) return null;
  scored.sort((x, y) => y.score - x.score || y.a.appliedAt.getTime() - x.a.appliedAt.getTime());
  const best = scored[0]!;
  const second = scored[1];
  // Two different companies equally likely: don't guess.
  if (second && second.score === best.score && second.a.company.toLowerCase() !== best.a.company.toLowerCase()) return null;
  return { id: best.a.id, by: best.inHead ? "company in sender/subject" : "company in body" };
}
