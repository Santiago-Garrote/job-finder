import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type BrowserContext } from "playwright";
import { linkedInProfileDir, siteRunProfileDir, siteSessionsPath, sitesProfileDir } from "./storage.ts";

/**
 * The lane's browser profile is held by another browser (an application, a login or a
 * handoff window). Not the application's fault: it goes back in the queue as it was.
 */
export class BrowserBusyError extends Error {}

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
      throw new BrowserBusyError("The LinkedIn browser is already open (another application or the login window). Close it and retry.");
    }
    throw e;
  }
}

/**
 * The company-site lane's browser: applications on company sites and outside LinkedIn,
 * alongside LinkedIn's. Its own profile, never logged into LinkedIn; the sign-ins you made
 * in handoff windows are loaded into it (loadSiteSessions).
 */
export async function openSiteRunBrowser(opts: { headless: boolean }): Promise<BrowserContext> {
  try {
    return await chromium.launchPersistentContext(siteRunProfileDir(), {
      headless: opts.headless,
      viewport: { width: 1280, height: 900 },
      args: ["--disable-blink-features=AutomationControlled"],
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (/ProcessSingleton|profile.*in use|SingletonLock/i.test(message)) throw new BrowserBusyError("The company-site browser is already in use by another application.");
    throw e;
  }
}

/**
 * The visible browser for handoffs (its own profile, so LinkedIn's stays free for the
 * queue). Fails while another handoff window is open.
 */
export async function openSitesBrowser(): Promise<BrowserContext> {
  try {
    return await chromium.launchPersistentContext(sitesProfileDir(), { headless: false, viewport: null });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (/ProcessSingleton|profile.*in use|SingletonLock/i.test(message)) throw new Error("A handoff window is already open; finish or close it first.");
    throw e;
  }
}

type Cookies = Awaited<ReturnType<BrowserContext["cookies"]>>;

/** Keep the sign-ins made in a handoff window (company sites only, never LinkedIn's). */
export async function saveSiteSessions(context: BrowserContext) {
  const fresh = (await context.cookies()).filter((c) => !/linkedin\.com$/.test(c.domain));
  const saved = await readSiteSessions();
  const key = (c: Cookies[number]) => `${c.domain}|${c.path}|${c.name}`;
  const merged = new Map([...saved, ...fresh].map((c) => [key(c), c]));
  await writeFile(siteSessionsPath(), JSON.stringify([...merged.values()], null, 1));
}

async function readSiteSessions(): Promise<Cookies> {
  try {
    return JSON.parse(await readFile(siteSessionsPath(), "utf8")) as Cookies;
  } catch {
    return [];
  }
}

/** Load the company-site sign-ins into an automatic run's browser. */
export async function loadSiteSessions(context: BrowserContext) {
  const now = Date.now() / 1000;
  const cookies = (await readSiteSessions()).filter((c) => c.expires === -1 || c.expires > now);
  if (cookies.length) await context.addCookies(cookies).catch(() => {});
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
