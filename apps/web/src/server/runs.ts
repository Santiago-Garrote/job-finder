import "server-only";
import { createHash } from "node:crypto";
import { extractRequirements, githubProjects, importProfile, MAX_PICKED_REPOS, mergeGithub, readGithub, readGithubRepos, requirementCoverage, tailorCv, type JobPosting, type JobRequirements } from "@jf/core";
import { applyToJob, cvFingerprint, readSessionInfo, type EasyApplyOutcome } from "@jf/apply";
import { analyzePending, awaitingApplyCheck, awaitingDescription, describeJob, pausedUntil, runSearch } from "@jf/discovery";
import { cvVersion, getApplySettings, job } from "@jf/db";
import { findTargets } from "@jf/outreach";
import { asc, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { extractText } from "unpdf";
import type { RunEvent } from "@/lib/run-events";
import { db } from "./db";
import { githubToken } from "./github";
import { getLlm, overrideFrom } from "./llm";
import { loadValidProfile } from "./queries";

type Emit = (e: RunEvent) => void;

/** Pasted CV or uploaded PDF → draft profile for review. Nothing is saved. */
export async function runImport(formData: FormData, emit: Emit) {
  let text = String(formData.get("text") ?? "").trim();
  const file = formData.get("file");
  if (file instanceof File && file.size > 0) {
    emit({ type: "step", label: "Reading the PDF" });
    const { text: pages } = await extractText(new Uint8Array(await file.arrayBuffer()), { mergePages: true });
    text = [text, pages].filter(Boolean).join("\n\n");
  }
  if (text.length < 50) return emit({ type: "error", message: "Paste your CV text or upload a PDF first." });

  emit({ type: "step", label: "Transcribing your CV" });
  const llm = await getLlm({ override: overrideFrom(formData), emit });
  emit({ type: "done", draft: await importProfile(llm, text) });
}

/** Repos picked from the connected account (`repos`) and GitHub links (`links`, one per line) → the profile with their repos as projects and skills, for review. Nothing is saved. */
export async function runGithub(formData: FormData, emit: Emit) {
  const stored = await loadValidProfile();
  if (!stored) return emit({ type: "error", message: "Save your profile first (or import your CV), then add GitHub to it." });
  const links = String(formData.get("links") ?? "").split(/[\s,]+/).filter(Boolean);
  const picked = formData.getAll("repos").map(String).filter(Boolean);
  if (!links.length && !picked.length) return emit({ type: "error", message: "Pick some repos or paste a GitHub link first." });
  if (picked.length > MAX_PICKED_REPOS) return emit({ type: "error", message: `Pick at most ${MAX_PICKED_REPOS} repos at a time.` });

  emit({ type: "step", label: "Reading GitHub" });
  // Connected: private repos too, your own commits and pull requests, and 5,000 reads an hour.
  const auth = await githubToken();
  const o = { token: auth?.token ?? process.env.GITHUB_TOKEN ?? undefined, login: auth?.login, log: (label: string) => emit({ type: "info", label }) };
  const [fromPicked, fromLinks] = await Promise.all([
    picked.length ? readGithubRepos(picked, o) : { repos: [], skipped: [] },
    links.length ? readGithub(links, o) : { repos: [], skipped: [] },
  ]);
  const seen = new Set<string>();
  const read = {
    repos: [...fromPicked.repos, ...fromLinks.repos].filter((r) => !seen.has(r.fullName.toLowerCase()) && seen.add(r.fullName.toLowerCase())),
    skipped: [...fromPicked.skipped, ...fromLinks.skipped],
  };
  if (auth) emit({ type: "info", label: `Reading your commits and pull requests as ${auth.login}` });
  if (!read.repos.length) {
    const why = read.skipped.map((s) => `${s.what}: ${s.reason}`).join("; ");
    return emit({ type: "error", message: `No repos to read${why ? ` (${why})` : ""}.` });
  }
  emit({ type: "info", label: `${read.repos.length} repo${read.repos.length === 1 ? "" : "s"}: ${read.repos.map((r) => r.fullName).join(", ")}` });

  emit({ type: "step", label: "Turning the repos into projects" });
  const llm = await getLlm({ override: overrideFrom(formData), emit });
  const draft = await githubProjects(llm, read, stored.profile);
  const merged = mergeGithub(stored.profile, draft, read);
  emit({
    type: "done",
    draft: merged.profile,
    github: {
      version: stored.version,
      added: merged.added,
      updated: merged.updated,
      skills: merged.skills,
      skipped: [...draft.skipped.map((s) => ({ what: s.repo, reason: s.reason })), ...read.skipped],
    },
  });
}

/** A stored job (`jobId`) or a pasted posting → tailored, truth-checked CV version. */
export async function runTailor(formData: FormData, emit: Emit) {
  const stored = await loadValidProfile();
  if (!stored) return emit({ type: "error", message: "Save your profile first." });
  const lang = formData.get("lang") === "es" ? "es" : "en";

  const target = await resolveJob(formData);
  if ("error" in target) return emit({ type: "error", message: target.error });
  const { posting, jobId } = target;
  const llm = await getLlm({ override: overrideFrom(formData), emit });

  let requirements = target.requirements;
  if (requirements) {
    emit({ type: "step", label: "Using the requirements already read from this offer" });
  } else {
    emit({ type: "step", label: "Reading the job offer" });
    requirements = await extractRequirements(llm, posting);
  }
  emit({ type: "step", label: "Tailoring your CV" });
  const result = await tailorCv(llm, stored.profile, posting, requirements);
  const { score } = requirementCoverage(stored.profile, requirements);

  emit({ type: "step", label: "Saving" });
  const [jobRow] = jobId
    ? await db.update(job).set({ requirements, matchScore: score, analyzedAt: new Date() }).where(eq(job.id, jobId)).returning({ id: job.id })
    : await db
        .insert(job)
        .values({ ...posting, requirements, matchScore: score, analyzedAt: new Date() })
        .onConflictDoUpdate({
          target: [job.source, job.externalId],
          set: { description: posting.description, requirements, matchScore: score },
        })
        .returning({ id: job.id });
  const [cv] = await db
    .insert(cvVersion)
    .values({
      kind: "tailored",
      jobId: jobRow!.id,
      profileVersion: stored.version,
      profileHash: cvFingerprint(stored.profile),
      lang,
      document: result.document,
      plan: result.plan,
      issues: result.issues,
      provider: result.provider,
      model: result.model,
    })
    .returning({ id: cvVersion.id });
  revalidatePath("/");
  emit({ type: "done", redirect: `/cv/${cv!.id}` });
}

type ResolvedJob =
  | { posting: JobPosting; jobId?: string; requirements?: JobRequirements | null }
  | { error: string };

async function resolveJob(formData: FormData): Promise<ResolvedJob> {
  const jobId = String(formData.get("jobId") ?? "");
  if (jobId) {
    const [row] = await db.select().from(job).where(eq(job.id, jobId));
    if (!row) return { error: "That job no longer exists." };
    if (!row.description) return { error: "This job's description hasn't been fetched yet; run its search again later." };
    return {
      jobId,
      requirements: row.requirements,
      posting: {
        source: row.source,
        externalId: row.externalId,
        url: row.url,
        company: row.company,
        title: row.title,
        location: row.location ?? undefined,
        description: row.description,
      },
    };
  }
  const url = String(formData.get("url") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim();
  const posting: JobPosting = {
    source: "manual",
    url: url || "https://example.invalid/manual",
    company: String(formData.get("company") ?? "").trim(),
    title: String(formData.get("title") ?? "").trim(),
    description,
    // Same URL (or same text, when there's no URL) → same job row.
    externalId: createHash("sha256").update(url || description).digest("hex").slice(0, 24),
  };
  if (!posting.company || !posting.title || description.length < 100) {
    return { error: "Company, title and the full job description are required." };
  }
  return { posting };
}

/** Run a saved search now, then read the requirements of what it found (up to 10 jobs). */
export async function runSearchNow(formData: FormData, emit: Emit) {
  const searchId = String(formData.get("searchId") ?? "");
  emit({ type: "step", label: "Looking for jobs" });
  const stats = await runSearch(db, searchId, { log: (label) => emit({ type: "info", label }) });
  revalidatePath("/searches");
  revalidatePath("/jobs");
  revalidatePath("/hunts", "layout");
  if (stats.added || stats.described) {
    emit({ type: "step", label: "Reading the new offers" });
    const llm = await getLlm({ override: overrideFrom(formData), emit });
    const r = await analyzePending(db, llm, { limit: 10, log: (label) => emit({ type: "info", label }) });
    if (r.rateLimited) emit({ type: "info", label: "Every AI provider is at its limit; the worker will finish the rest later." });
  }
  if (stats.waiting) {
    emit({
      type: "info",
      label: `${stats.waiting} jobs are waiting for their LinkedIn description. The worker fetches one every 1–2 minutes and reads each as it arrives.`,
    });
  }
  emit({ type: "done", redirect: "/jobs" });
}

/** Fetch one LinkedIn job's description now, then read and score it. */
export async function runDescribe(formData: FormData, emit: Emit) {
  const jobId = String(formData.get("jobId") ?? "");
  const [row] = await db.select().from(job).where(eq(job.id, jobId));
  if (!row) return emit({ type: "error", message: "That job no longer exists." });

  if (row.description == null) {
    emit({ type: "step", label: "Fetching the description from LinkedIn" });
    const paused = await pausedUntil(db, "linkedin");
    if (paused) emit({ type: "info", label: "LinkedIn refused recently; trying anyway" });
    const r = await describeJob(db, jobId, { log: (label) => emit({ type: "info", label }) });
    revalidatePath(`/jobs/${jobId}`);
    if (r.status === "throttled") {
      const at = r.until.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
      return emit({ type: "error", message: `LinkedIn is refusing requests right now. The worker will try again after ${at}.` });
    }
    if (r.status === "gone") return emit({ type: "error", message: "This posting was taken down; it's been marked closed." });
    if (r.status === "failed") return emit({ type: "error", message: r.error });
  }

  emit({ type: "step", label: "Reading the offer" });
  const llm = await getLlm({ override: overrideFrom(formData), emit });
  const a = await analyzePending(db, llm, { jobId, log: (label) => emit({ type: "info", label }) });
  revalidatePath(`/jobs/${jobId}`);
  revalidatePath("/jobs");
  revalidatePath("/hunts", "layout");
  if (a.rateLimited) return emit({ type: "error", message: "Every AI provider is at its limit; the worker will read it later." });
  emit({ type: "done" });
}

/**
 * Extra gap between jobs in "Fetch all" / "Check all", on top of the fetch's own 3–7s
 * pause. LinkedIn refuses about 8 requests in a minute or two however they're spread,
 * so bulk runs go at roughly one job per 40–60s.
 */
const FETCH_ALL_GAP_MS = () => 35_000 + Math.random() * 18_000;

const FETCH_KIND = {
  descriptions: { where: awaitingDescription, noun: "descriptions", none: "No jobs are waiting for a description." },
  checks: { where: awaitingApplyCheck, noun: "Easy Apply checks", none: "Every job has been checked for Easy Apply." },
} as const;

/**
 * Fetch the LinkedIn page of every waiting job, shortlisted first, one at a time and
 * paced to stay under LinkedIn's burst limit; stops at a refusal. "descriptions" also
 * reads and scores each new offer; "checks" only records Easy Apply vs company site.
 */
export async function runFetchAll(formData: FormData, emit: Emit, kind: keyof typeof FETCH_KIND) {
  const k = FETCH_KIND[kind];
  const waiting = await db
    .select({ id: job.id, title: job.title, company: job.company })
    .from(job)
    .where(k.where())
    .orderBy(sql`${job.status} = 'shortlisted' desc`, asc(job.discoveredAt));
  if (!waiting.length) return emit({ type: "error", message: k.none });

  emit({
    type: "info",
    label: `${waiting.length} jobs, about a minute each (LinkedIn refuses faster bursts), so roughly ${Math.ceil(waiting.length * 0.85)} minutes. You can leave this page; it keeps going.`,
  });
  if (await pausedUntil(db, "linkedin")) emit({ type: "info", label: "LinkedIn refused recently; trying anyway" });
  const llm = kind === "descriptions" ? await getLlm({ override: overrideFrom(formData), emit }) : null;
  let fetched = 0;
  const methods = { easy_apply: 0, offsite: 0, unknown: 0 };
  for (const [i, j] of waiting.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, FETCH_ALL_GAP_MS()));
    emit({ type: "step", label: `${i + 1}/${waiting.length}: ${j.title} · ${j.company}` });
    const r = await describeJob(db, j.id);
    if (r.status === "throttled") {
      const at = r.until.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
      revalidatePath("/jobs");
      revalidatePath("/hunts", "layout");
      return emit({
        type: "error",
        message: `LinkedIn refused after ${fetched} ${k.noun}. The worker continues with the other ${waiting.length - i} after ${at}.`,
      });
    }
    if (r.status === "gone") {
      emit({ type: "info", label: "Taken down; marked closed" });
      continue;
    }
    if (r.status === "failed") {
      emit({ type: "info", label: r.error });
      continue;
    }
    fetched++;
    const [row] = await db.select({ applyMethod: job.applyMethod }).from(job).where(eq(job.id, j.id));
    const method = row?.applyMethod ?? "unknown";
    methods[method]++;
    emit({ type: "info", label: method === "easy_apply" ? "Easy Apply" : method === "offsite" ? "Applies on the company site" : "Couldn't tell how it's applied to" });
    if (llm) {
      const a = await analyzePending(db, llm, { jobId: j.id, log: (label) => emit({ type: "info", label }) });
      if (a.rateLimited) emit({ type: "info", label: "Every AI provider is at its limit; the worker reads the rest later." });
    }
  }
  revalidatePath("/jobs");
  revalidatePath("/hunts", "layout");
  emit({
    type: "info",
    label: `Done: ${fetched} of ${waiting.length} · ${methods.easy_apply} Easy Apply, ${methods.offsite} company site${methods.unknown ? `, ${methods.unknown} unclear` : ""}`,
  });
  emit({ type: "done" });
}

/** Apply to one job now (Easy Apply, a company site, or by email), following the dry-run settings. */
export async function runApply(formData: FormData, emit: Emit) {
  const jobId = String(formData.get("jobId") ?? "");
  const [target] = await db.select({ source: job.source }).from(job).where(eq(job.id, jobId));
  if (target?.source === "linkedin" && !(await readSessionInfo())) {
    return emit({ type: "error", message: "LinkedIn isn't connected. In a terminal, run `nix develop -c pnpm linkedin:login` and log in." });
  }
  const settings = await getApplySettings(db);
  emit({ type: "step", label: settings.dryRun ? "Applying (dry run: nothing will be sent)" : "Applying" });
  const llm = await getLlm({ override: overrideFrom(formData), emit });
  const r = await applyToJob(db, llm, jobId, {
    dryRun: settings.dryRun,
    emailDryRun: settings.dryRun || settings.email.dryRun,
    // A visible window needs a screen; a server has none.
    headless: !settings.showBrowser || (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY),
    log: (label) => emit({ type: "info", label }),
  });
  revalidatePath("/applications");
  revalidatePath("/hunts", "layout");
  revalidatePath(`/jobs/${jobId}`);
  const o = r.outcome;
  const message: Record<EasyApplyOutcome["status"], string> = {
    submitted: "Application sent.",
    dry_run: "Dry run finished: every field was filled and it stopped before sending. Check the answers.",
    external: ("reason" in o && o.reason) || "This one applies on the company's site, and it couldn't be done automatically.",
    cancelled: ("reason" in o && o.reason) || "Cancelled",
    needs_attention: ("reason" in o && o.reason) || "Needs a look",
    logged_out: "Your LinkedIn login expired. Run `nix develop -c pnpm linkedin:login` again.",
    blocked: "LinkedIn showed a security check. Automatic applying is now off; open LinkedIn in your browser and resolve it.",
  };
  if (o.status === "submitted" || o.status === "dry_run") emit({ type: "info", label: message[o.status] });
  else return emit({ type: "error", message: `${message[o.status]} Details: /applications/${r.applicationId}` });
  emit({ type: "done", redirect: `/applications/${r.applicationId}` });
}

/** Search the web for new targets for a campaign; they're added unverified, for you to check. */
export async function runFindTargets(formData: FormData, emit: Emit) {
  const campaignId = String(formData.get("campaignId") ?? "");
  const count = Math.max(1, Math.min(25, Number(formData.get("count")) || 10));
  const hint = String(formData.get("hint") ?? "");
  const llm = await getLlm({ override: overrideFrom(formData), emit });
  emit({ type: "step", label: "Searching the web" });
  const r = await findTargets(db, llm, { campaignId, count, hint, log: (label) => emit({ type: "info", label: label.trim() }) });
  emit({
    type: "step",
    label: `Added ${r.added.length}${r.skipped.length ? `, skipped ${r.skipped.length} (${r.skipped.map((s) => `${s.name}: ${s.why}`).join("; ")})` : ""}. Check each one below.`,
  });
  revalidatePath("/campaigns", "layout");
  emit({ type: "done" });
}
