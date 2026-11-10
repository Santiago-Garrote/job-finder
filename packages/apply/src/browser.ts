import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type BrowserContext } from "playwright";
import { linkedInProfileDir } from "./storage.ts";

/**
 * A persistent Chromium profile, so the LinkedIn login survives between runs the way
 * it does in a normal browser. Only one process can use it at a time.
 */
export async function openLinkedInBrowser(opts: { headless: boolean }): Promise<BrowserContext> {
  try {
    return await chromium.launchPersistentContext(linkedInProfileDir(), {
      headless: opts.headless,
      viewport: { width: 1280, height: 900 },
      // Don't advertise automation in navigator.webdriver.
      args: ["--disable-blink-features=AutomationControlled"],
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (/ProcessSingleton|profile.*in use|SingletonLock/i.test(message)) {
      throw new Error("The LinkedIn browser is already open (another application or the login window). Close it and retry.");
    }
    throw e;
  }
}

/** LinkedIn's session cookie; present only while logged in. */
export async function hasLinkedInSession(context: BrowserContext): Promise<boolean> {
  const cookies = await context.cookies("https://www.linkedin.com");
  return cookies.some((c) => c.name === "li_at" && (c.expires === -1 || c.expires * 1000 > Date.now()));
}

const markerPath = () => path.join(linkedInProfileDir(), "jf-session.json");

export interface SessionInfo {
  connectedAt: string;
}

/** Written by the login script; cleared when a run finds the session expired. */
export async function readSessionInfo(): Promise<SessionInfo | null> {
  try {
    return JSON.parse(await readFile(markerPath(), "utf8")) as SessionInfo;
  } catch {
    return null;
  }
}

export async function writeSessionInfo(info: SessionInfo) {
  await writeFile(markerPath(), JSON.stringify(info));
}

export async function clearSessionInfo() {
  await rm(markerPath(), { force: true });
}
