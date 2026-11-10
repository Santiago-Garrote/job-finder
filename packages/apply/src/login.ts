/**
 * `pnpm linkedin:login`: opens a browser window on LinkedIn's login page. Log in as
 * usual (2FA included); the session is saved in STORAGE_DIR/browser/linkedin and the
 * window closes by itself once you're in.
 */
import path from "node:path";
import { hasLinkedInSession, openLinkedInBrowser, writeSessionInfo } from "./browser.ts";
import { linkedInProfileDir } from "./storage.ts";

try {
  process.loadEnvFile(path.join(import.meta.dirname, "../../../.env"));
} catch {
  // No .env: rely on the real environment.
}

const TIMEOUT_MS = 10 * 60_000;

const context = await openLinkedInBrowser({ headless: false });
const page = context.pages()[0] ?? (await context.newPage());
await page.goto("https://www.linkedin.com/login");
console.log(`Log in to LinkedIn in the browser window (profile: ${linkedInProfileDir()}).`);

const started = Date.now();
let ok = false;
while (Date.now() - started < TIMEOUT_MS) {
  if (context.pages().length === 0) break; // window closed by hand
  // The session cookie alone can exist before 2FA is done; wait to land on the feed.
  if ((await hasLinkedInSession(context)) && /linkedin\.com\/(feed|jobs|in\/|mynetwork)/.test(page.url())) {
    ok = true;
    break;
  }
  await new Promise((r) => setTimeout(r, 1000));
}

if (ok) {
  await writeSessionInfo({ connectedAt: new Date().toISOString() });
  console.log("Logged in. The session is saved; applications will use it.");
} else {
  console.log("Not logged in (window closed or timed out). Run `pnpm linkedin:login` again.");
}
await context.close().catch(() => {});
process.exit(ok ? 0 : 1);
