"use server";

import { rm } from "node:fs/promises";
import path from "node:path";
import { storageDir } from "@jf/apply";
import { Profile } from "@jf/core";
import { draftSearches, parseSearchQuery, planSearches, type ChatMessage, type SearchChange, type SearchDraft } from "@jf/discovery";
import { deleteSearchAndJobs, firstHuntId, getApplySettings, job, jobHunt, previewSearchDelete, profile, search } from "@jf/db";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "./db";
import { getLlm } from "./llm";
import { loadSearches, loadSearchStats } from "./queries";

export interface SearchInput {
  id?: string;
  name: string;
  source: string;
  query: unknown;
  intervalHours: number;
  enabled: boolean;
  /** Apply automatically (or, for Freelancer.com, let the AI bid) to jobs scoring at least `minScore`. */
  autoApply: boolean;
  minScore: number;
  /** The hunt it finds jobs for; left as it is when not given (a new search without one goes to the first hunt). */
  huntId?: string | null;
}

export type SearchResult = { ok: true; id: string } | { ok: false; error: string };

export async function saveSearch(input: SearchInput): Promise<SearchResult> {
  if (!input.name.trim()) return { ok: false, error: "Give the search a name." };
  let parsed;
  try {
    parsed = parseSearchQuery(input.source, input.query);
  } catch (e) {
    return { ok: false, error: e instanceof z.ZodError ? z.prettifyError(e) : String(e) };
  }
  const values = {
    name: input.name.trim(),
    source: parsed.source,
    query: parsed.query,
    intervalHours: Math.min(168, Math.max(1, Math.round(input.intervalHours))),
    enabled: input.enabled,
    autoApply: input.autoApply,
    minScore: Math.min(100, Math.max(0, Math.round(input.minScore))),
    ...(input.huntId !== undefined ? { huntId: input.huntId } : {}),
  };
  const [row] = input.id
    ? await db.update(search).set(values).where(eq(search.id, input.id)).returning({ id: search.id })
    : await db.insert(search).values(values).returning({ id: search.id });
  if (!row) return { ok: false, error: "Search not found." };
  revalidatePath("/searches");
  revalidatePath("/hunts", "layout");
  return { ok: true, id: row.id };
}

/**
 * Delete a search and everything it found that never went out, its unsent applications
 * included, with their screenshots and saved pages; what was sent or replied to stays
 * (deleteSearchAndJobs).
 */
export async function deleteSearch(id: string): Promise<{ deleted: number; kept: number; applications: number }> {
  const { deleted, kept, applicationIds } = await deleteSearchAndJobs(db, id);
  await Promise.all(applicationIds.map((a) => rm(path.join(storageDir(), "applications", a), { recursive: true, force: true }).catch(() => {})));
  revalidatePath("/", "layout");
  return { deleted, kept, applications: applicationIds.length };
}

export async function setSearchEnabled(id: string, enabled: boolean) {
  await db.update(search).set({ enabled }).where(eq(search.id, id));
  revalidatePath("/searches");
}

const JobStatus = z.enum(["new", "shortlisted", "skipped", "applied", "closed"]);

export async function setJobStatus(id: string, status: z.infer<typeof JobStatus>) {
  await db.update(job).set({ status: JobStatus.parse(status) }).where(eq(job.id, id));
  revalidatePath("/jobs");
  revalidatePath("/hunts", "layout");
  revalidatePath(`/jobs/${id}`);
}

export type DraftResult = { ok: true; drafts: SearchDraft[] } | { ok: false; error: string };

/**
 * Searches written by the AI from your description, with your profile and existing
 * searches as context. Nothing is saved: the drafts open in the form for review.
 */
export async function draftSearchesFromText(description: string): Promise<DraftResult> {
  const text = description.trim();
  if (text.length < 5) return { ok: false, error: "Describe the jobs you're looking for first." };
  if (text.length > 2000) return { ok: false, error: "That's a bit long; keep it under 2000 characters." };
  const [summary, existing] = await Promise.all([profileSummary(), db.select({ name: search.name }).from(search)]);
  try {
    const drafts = await draftSearches(await getLlm(), text, { profile: summary, existing: existing.map((s) => s.name) });
    return { ok: true, drafts };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Your profile in a few lines, for the AI writing searches. */
async function profileSummary(): Promise<string | undefined> {
  const [row] = await db.select({ data: profile.data }).from(profile).where(eq(profile.id, 1));
  const p = Profile.safeParse(row?.data);
  if (!p.success) return undefined;
  return [
    p.data.basics.headline,
    p.data.basics.location && `Lives in ${p.data.basics.location}`,
    p.data.experiences.length && `Experience: ${p.data.experiences.map((e) => `${e.title} at ${e.company} (${e.start} to ${e.end ?? "now"})`).join("; ")}`,
    p.data.education.length && `Education: ${p.data.education.map((e) => `${e.degree ?? ""} ${e.field ?? ""} at ${e.institution}${e.end ? "" : " (in progress)"}`.trim()).join("; ")}`,
    p.data.skills.length && `Skills: ${p.data.skills.map((s) => s.name).slice(0, 40).join(", ")}`,
    p.data.languages.length && `Languages: ${p.data.languages.map((l) => `${l.name} (${l.level})`).join(", ")}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** A proposed change as the chat shows it: a title and what it changes, line by line. */
export interface ChangeView {
  change: SearchChange;
  title: string;
  lines: string[];
}

/** A hunt, and whether it's the first (which also has the searches no hunt claims). */
async function loadHuntRef(id: string) {
  const [[h], first] = await Promise.all([db.select({ id: jobHunt.id, name: jobHunt.name, goal: jobHunt.goal }).from(jobHunt).where(eq(jobHunt.id, id)), firstHuntId(db)]);
  return h ? { ...h, first: h.id === first } : null;
}

export type ChatResult = { ok: true; reply: string; changes: ChangeView[] } | { ok: false; error: string };

/**
 * One turn of the search chat: the AI sees your profile, your searches with how each has
 * done, and the conversation, and answers with changes to propose. Nothing is saved here.
 */
export async function chatAboutSearches(messages: ChatMessage[], huntId?: string): Promise<ChatResult> {
  const convo = messages
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-30)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 6000) }));
  if (convo.at(-1)?.role !== "user") return { ok: false, error: "Write a message first." };
  // In a hunt: its searches only, and what it's after.
  const hunt = huntId ? await loadHuntRef(huntId) : null;
  const [summary, searches, stats, settings] = await Promise.all([profileSummary(), loadSearches(hunt ?? undefined), loadSearchStats(), getApplySettings(db)]);
  const cap = (n: number | undefined) => (n ? `${n} a day` : "no daily limit");
  try {
    const plan = await planSearches(await getLlm(), convo, {
      profile: hunt?.goal ? `${summary}\n\nThis set of searches is for one track of the job search, "${hunt.name}": ${hunt.goal}` : summary,
      settings: `auto-apply ${settings.enabled ? "on" : "off"}, dry run ${settings.dryRun ? "on" : "off"}; LinkedIn ${cap(settings.dailyCap.linkedin)}, company sites and email ${cap(settings.dailyCap.other)}, Freelancer bids ${cap(settings.dailyCap.freelancer)}`,
      searches: searches.map((s) => ({
        id: s.id,
        name: s.name,
        source: s.source,
        enabled: s.enabled,
        autoApply: s.autoApply,
        minScore: s.minScore,
        intervalHours: s.intervalHours,
        query: s.query,
        stats: stats.get(s.id) ?? "nothing yet",
      })),
    });
    const byId = new Map(searches.map((s) => [s.id, s]));
    const changes = await Promise.all(plan.changes.map((c) => describeChange(c, byId)));
    return { ok: true, reply: plan.reply, changes };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

type StoredSearch = Awaited<ReturnType<typeof loadSearches>>[number];

/** Field paths in plain words, for the list of what an edit changes. */
const FIELD: Record<string, string> = {
  name: "Name",
  minScore: "Minimum match",
  intervalHours: "Runs every (hours)",
  autoApply: "Auto-apply",
  keywords: "Keywords",
  location: "Location",
  remote: "Remote only (LinkedIn)",
  postedWithin: "Posted within",
  jobTypes: "Job types",
  skills: "Skills",
  projectTypes: "Project types",
  categories: "Categories",
  boards: "Boards",
  maxResults: "Results per run",
  "filters.titleInclude": "Title must contain one of",
  "filters.titleExclude": "Title must not contain",
  "filters.locationInclude": "Location must contain one of",
  "filters.remoteOnly": "Remote only",
  "filters.maxAgeDays": "Newer than (days)",
  "filters.engagement": "Kinds of work",
  "filters.minPayUsd": "Minimum pay (USD)",
  "filters.minPayPer": "Pay per",
  "filters.minProjectUsd": "Minimum project budget (USD)",
};

/** A search's settings as flat field → text, for comparing before and after. */
function flatten(value: unknown, prefix = ""): Record<string, string> {
  // The pay period says nothing without a minimum pay.
  if (prefix === "" && value && typeof value === "object") {
    const f = (value as { filters?: Record<string, unknown> }).filters;
    if (f && f.minPayUsd == null && "minPayPer" in f) {
      const { minPayPer: _, ...rest } = f;
      value = { ...(value as object), filters: rest };
    }
  }
  if (value === null || value === undefined) return {};
  if (Array.isArray(value)) return { [prefix]: value.length ? value.join(", ") : "(any)" };
  if (typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => Object.entries(flatten(v, prefix ? `${prefix}.${k}` : k))));
  }
  return { [prefix]: typeof value === "boolean" ? (value ? "yes" : "no") : String(value) };
}

async function describeChange(c: SearchChange, byId: Map<string, StoredSearch>): Promise<ChangeView> {
  const label = (k: string) => FIELD[k] ?? k;
  const settingsOf = (d: SearchDraft, autoApply: boolean) =>
    flatten({ name: d.name, minScore: d.minScore, intervalHours: d.intervalHours, autoApply, ...(d.query.query as object) });
  if (c.action === "create") {
    const lines = Object.entries(settingsOf(c.draft, c.autoApply))
      .filter(([, v]) => v && v !== "(any)")
      .map(([k, v]) => `${label(k)}: ${v}`);
    return { change: c, title: `Create "${c.draft.name}" (${c.draft.query.source})`, lines };
  }
  const current = byId.get(c.searchId)!;
  if (c.action === "update") {
    const before = flatten({ name: current.name, minScore: current.minScore, intervalHours: current.intervalHours, autoApply: current.autoApply, ...(current.query as object) });
    const after = settingsOf(c.draft, c.autoApply);
    const lines = [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((k) => (before[k] ?? "(any)") !== (after[k] ?? "(any)"))
      .map((k) => `${label(k)}: ${before[k] ?? "(any)"} → ${after[k] ?? "(any)"}`);
    return { change: c, title: `Edit "${current.name}"`, lines: lines.length ? lines : ["No setting changes."] };
  }
  if (c.action === "delete") {
    const p = await previewSearchDelete(db, c.searchId);
    return {
      change: c,
      title: `Delete "${current.name}"`,
      lines: [`Deletes ${p.jobs} jobs and ${p.applications} applications that weren't sent; keeps ${p.kept} that went out.`],
    };
  }
  return { change: c, title: `${c.action === "pause" ? "Pause" : "Resume"} "${current.name}"`, lines: [] };
}

/** Apply the changes you picked from the chat, in order; each one's result, so a failure doesn't hide the rest. */
export async function applySearchChanges(changes: SearchChange[], huntId?: string): Promise<{ ok: boolean; results: string[] }> {
  const results: string[] = [];
  let ok = true;
  for (const c of changes) {
    try {
      if (c.action === "create" || c.action === "update") {
        const [current] = c.action === "update" ? await db.select({ enabled: search.enabled }).from(search).where(eq(search.id, c.searchId)) : [];
        if (c.action === "update" && !current) throw new Error("that search no longer exists");
        const r = await saveSearch({
          id: c.action === "update" ? c.searchId : undefined,
          name: c.draft.name,
          source: c.draft.query.source,
          query: c.draft.query.query,
          intervalHours: c.draft.intervalHours,
          enabled: current?.enabled ?? true,
          autoApply: c.autoApply,
          minScore: c.draft.minScore,
          // New ones go in the hunt the chat is in.
          ...(c.action === "create" && huntId ? { huntId } : {}),
        });
        if (!r.ok) throw new Error(r.error);
        results.push(`${c.action === "create" ? "Created" : "Updated"} "${c.draft.name}"`);
      } else if (c.action === "delete") {
        const r = await deleteSearch(c.searchId);
        results.push(`Deleted a search: ${r.deleted} jobs and ${r.applications} unsent applications`);
      } else {
        await setSearchEnabled(c.searchId, c.action === "resume");
        results.push(c.action === "resume" ? "Resumed a search" : "Paused a search");
      }
    } catch (e) {
      ok = false;
      results.push(`Couldn't ${c.action}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  revalidatePath("/", "layout");
  return { ok, results };
}
