/**
 * `pnpm site:login <url>`: opens the handoff browser on a company's site (Universia,
 * a company's Workday…). Sign in or sign up as usual, then close the window: the session
 * is kept, and automatic applications on that site run signed in from then on.
 */
import path from "node:path";
import { openSitesBrowser, saveSiteSessions } from "./browser.ts";
import { waitForYou } from "./handoff-session.ts";

try {
  process.loadEnvFile(path.join(import.meta.dirname, "../../../.env"));
} catch {
  // No .env: rely on the real environment.
}

const url = process.argv[2];
if (!url || !/^https?:\/\//.test(url)) {
  console.log("Usage: pnpm site:login <https://the-site/where-you-sign-in>");
  process.exit(1);
}

const context = await openSitesBrowser();
const page = context.pages()[0] ?? (await context.newPage());
await page.goto(url);
console.log("Sign in (or sign up) in the browser window, then close it.");
// Saved as you go: once the last window closes, its cookies can't be read any more.
await waitForYou(context, () => saveSiteSessions(context));
await context.close().catch(() => {});
console.log("Saved. Automatic applications on that site will run signed in.");
process.exit(0);
