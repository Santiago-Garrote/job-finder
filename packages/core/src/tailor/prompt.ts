import type { JobPosting, JobRequirements } from "../job.ts";
import type { Profile } from "../profile.ts";

export const EXTRACT_SYSTEM = `You analyse job postings. Extract what the employer requires. One item per technology or domain, using short canonical names ("PostgreSQL", "React", "AWS", "payments"), never compound phrases like "Fintech/payments experience". Do not infer requirements that are not stated. For engagement, list only what the posting states (a project with a budget and no employment is "freelance"; "B2B" or "contractor" is "contract").`;

export function extractPrompt(job: JobPosting): string {
  return `Company: ${job.company}\nTitle: ${job.title}\nLocation: ${job.location ?? "unknown"}\n\n<job_description>\n${job.description}\n</job_description>`;
}

export const TAILOR_SYSTEM = `You tailor a candidate's CV to one job offer. The CV is assembled from the candidate's profile; you decide what to include, in what order, and how to phrase it.

The candidate's profile is the only source of truth. Every claim on the CV must already be in the profile:
- Reference experiences, bullets, projects and skills only by their ids from the profile.
- Include every experience id. For each, pick its most relevant bullets (at least one).
- A rewrite may rephrase, reorder, or shorten a bullet to foreground what the role cares about. It must not add technologies, numbers, scope, seniority, or outcomes that the original bullet (or its listed skills) doesn't state. If the job wants something the candidate lacks, leave it out. A missing keyword costs less than a false claim found in an interview.
- The headline and summary may only mention skills and facts from the profile.
- Write in the same language as the profile.

Anything that can't be traced to the profile is removed automatically, so a fabricated detail only makes the CV weaker.`;

export function tailorPrompt(profile: Profile, job: JobPosting, req: JobRequirements): string {
  // Screening answers are for forms, not the CV; leave them out of the context.
  const { screeningAnswers: _, ...cvProfile } = profile;
  return `<profile>\n${JSON.stringify(cvProfile, null, 2)}\n</profile>

<job>
Company: ${job.company}
Title: ${job.title}
Requirements (extracted): ${JSON.stringify(req)}

${job.description}
</job>`;
}
