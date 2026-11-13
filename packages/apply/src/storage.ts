import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";

/** The repo root: the nearest directory up from cwd with pnpm-workspace.yaml (web and worker run from apps/*). */
function repoRoot(): string {
  let dir = process.cwd();
  while (!existsSync(path.join(dir, "pnpm-workspace.yaml"))) {
    const up = path.dirname(dir);
    if (up === dir) return process.cwd();
    dir = up;
  }
  return dir;
}

/** STORAGE_DIR, resolved against the repo root when relative. */
export function storageDir(): string {
  return path.resolve(repoRoot(), process.env.STORAGE_DIR || ".data/storage");
}

/** Where one application's CV and screenshots go. */
export async function applicationDir(applicationId: string): Promise<string> {
  const dir = path.join(storageDir(), "applications", applicationId);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** Chromium profile holding the LinkedIn login. */
export function linkedInProfileDir(): string {
  return path.join(storageDir(), "browser", "linkedin");
}

/**
 * Chromium profile for handoffs: the visible window where you solve a captcha, sign in
 * to a company's site or finish an application. Sign-ins made there are copied to the
 * automatic runs (see saveSiteSessions).
 */
export function sitesProfileDir(): string {
  return path.join(storageDir(), "browser", "sites");
}

/** The company-site lane's own browser profile: never logged into LinkedIn, free while a handoff window is open. */
export function siteRunProfileDir(): string {
  return path.join(storageDir(), "browser", "site-runs");
}

/** Cookies from sign-ins on company sites, loaded into every automatic run. */
export function siteSessionsPath(): string {
  return path.join(storageDir(), "browser", "site-sessions.json");
}

/** Documents you uploaded for application questions (transcripts, certificates). */
export async function documentsDir(): Promise<string> {
  const dir = path.join(storageDir(), "documents");
  await mkdir(dir, { recursive: true });
  return dir;
}

/** Screening answers that are documents store "file:<name>" (a file in documentsDir). */
export const DOCUMENT_PREFIX = "file:";
