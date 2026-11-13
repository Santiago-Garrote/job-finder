/**
 * The live view (PLAN-phone.md, phase 4): a stopped application's browser window (a
 * captcha to solve, a step to finish, a site to sign in to) shown in the phone's bubble and
 * driven from it, so none of it needs the computer or the web app.
 *
 *   GET /phone/live/<application id>      the page: the window as a picture, and a text box
 *   GET /phone/live/<application id>/ws   frames out (JPEG, from Chromium's screencast),
 *                                         taps, scrolls, typing and keys in
 *
 * The window is the worker's handoff window (runHandoff), opened on the server's virtual
 * screen when the page asks for it; it's found through `OpenHandoff` from the same process.
 * Seeing the site's thank-you closes the handoff as sent, and the page says so.
 */
import type { BrowserPage as Page, CDPSession } from "@jf/apply";
import type { WebSocket } from "ws";
import { z } from "zod";
import { html } from "./bubble.ts";

/** What the live view needs from the worker: the open window, and asking for it to be opened. */
export interface LiveBackend {
  /** The application's handoff window, while it's open. */
  window(applicationId: string): { page(): Page | undefined; close(): Promise<void> } | undefined;
  /** Ask the worker to open it (handoff → requested); false when it isn't waiting for you. */
  open(applicationId: string): Promise<boolean>;
  /** Whether it's still waiting for you (not sent, not cancelled). */
  waiting(applicationId: string): Promise<{ title: string; company: string; kind: string } | null>;
}

export const livePath = (applicationId: string) => `/phone/live/${applicationId}`;

/** In from the page. Coordinates are fractions of the picture, so the page's scaling doesn't matter. */
const LiveInput = z.discriminatedUnion("t", [
  z.object({ t: z.literal("tap"), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
  z.object({ t: z.literal("scroll"), dy: z.number().min(-5000).max(5000) }),
  z.object({ t: z.literal("text"), text: z.string().max(2000) }),
  z.object({ t: z.literal("key"), key: z.enum(["Enter", "Backspace", "Tab", "Escape", "ArrowDown", "ArrowUp"]) }),
  z.object({ t: z.literal("back") }),
  z.object({ t: z.literal("close") }),
]);

const send = (ws: WebSocket, m: Record<string, unknown>) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
};

/**
 * One phone watching one window: open it if it isn't, stream its frames, play its input
 * back on it. Follows the newest tab (a sign-in popup) and ends when the window does.
 */
export function attachLive(ws: WebSocket, applicationId: string, backend: LiveBackend, log: (m: string) => void) {
  let page: Page | undefined;
  let cdp: CDPSession | undefined;
  /** The frame's size in page pixels, for turning a tap into a click. */
  let size = { w: 1280, h: 900 };
  let ended = false;
  let asked = false;

  const stopStream = async () => {
    const old = cdp;
    cdp = undefined;
    page = undefined;
    await old?.send("Page.stopScreencast").catch(() => {});
    await old?.detach().catch(() => {});
  };

  const stream = async (p: Page) => {
    await stopStream();
    page = p;
    const session = await p.context().newCDPSession(p);
    cdp = session;
    session.on("Page.screencastFrame", (f: { data: string; sessionId: number; metadata: { deviceWidth: number; deviceHeight: number } }) => {
      size = { w: f.metadata.deviceWidth, h: f.metadata.deviceHeight };
      send(ws, { t: "frame", data: f.data, w: size.w, h: size.h });
      void session.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
    });
    await session.send("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: 1400, maxHeight: 2400 });
  };

  /** Every second: the window opened, a new tab to follow, or the window gone (sent or closed). */
  const watch = setInterval(() => {
    void (async () => {
      if (ended) return;
      const win = backend.window(applicationId);
      if (!win) {
        if (page) {
          // It was open and isn't any more: sent, or closed.
          await stopStream();
          const still = await backend.waiting(applicationId);
          ended = true;
          send(ws, still ? { t: "closed" } : { t: "done" });
          return;
        }
        if (!asked) {
          asked = true;
          const ok = await backend.open(applicationId);
          send(ws, ok ? { t: "opening" } : { t: "error", message: "It isn't waiting for you any more." });
        }
        return;
      }
      const current = win.page();
      if (current && current !== page) await stream(current).catch((e) => log(`phone: live view: ${e instanceof Error ? e.message : e}`));
    })();
  }, 1_000);

  ws.on("message", (data, isBinary) => {
    if (isBinary) return;
    let input: z.infer<typeof LiveInput>;
    try {
      input = LiveInput.parse(JSON.parse(data.toString()));
    } catch {
      return;
    }
    const p = page;
    void (async () => {
      if (input.t === "close") {
        await backend.window(applicationId)?.close();
        return;
      }
      if (!p) return;
      switch (input.t) {
        case "tap":
          await p.mouse.click(input.x * size.w, input.y * size.h);
          break;
        case "scroll":
          await p.mouse.wheel(0, input.dy);
          break;
        case "text":
          await p.keyboard.insertText(input.text);
          break;
        case "key":
          await p.keyboard.press(input.key);
          break;
        case "back":
          await p.goBack().catch(() => {});
          break;
      }
    })().catch((e) => log(`phone: live input: ${e instanceof Error ? e.message : e}`));
  });

  ws.on("close", () => {
    clearInterval(watch);
    void stopStream();
  });
}

/** The page: the window as a picture you tap, a box to type into, and a few keys. */
export function livePage(applicationId: string, about: { title: string; company: string; kind: string }): string {
  const what = { captcha: "Solve the captcha", account: "Sign in (or sign up) once", finish: "Finish it", manual: "Apply" }[about.kind] ?? "Finish it";
  return `<!doctype html>${html`<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${about.company}: ${what}</title>
<link rel="stylesheet" href="/phone/static/bubble.css">
<link rel="stylesheet" href="/phone/static/live.css">
<script src="/phone/static/live.js" defer></script>
</head>
<body>
<main class="live" data-socket="${livePath(applicationId)}/ws">
<p class="eyebrow">${about.company}</p>
<h1>${what}</h1>
<p id="status" class="status">Opening the window on the server…</p>
<div id="frame" class="frame" hidden><img id="screen" alt="The application's window"></div>
<div class="row zoom"><button type="button" id="zoom">Zoom in</button><button type="button" id="back">Back</button></div>
<form id="type" class="act"><label for="text">Type into the selected field</label><input id="text" autocomplete="off" autocapitalize="off" spellcheck="false"><div class="row"><button type="submit" class="primary">Type</button><button type="button" data-key="Backspace">⌫</button><button type="button" data-key="Tab">Tab</button><button type="button" data-key="Enter">Enter</button></div></form>
<p class="muted">Tap the picture to click there; drag up or down to scroll. When the site says it got your application, this closes by itself.</p>
<div class="row"><button type="button" id="close">Close the window</button></div>
<p id="error" class="error" role="alert"></p>
</main>
</body>
</html>
`}`;
}

export const LIVE_CSS = `.live .frame { margin: 0 0 16px; border: 1px solid var(--line); border-radius: 12px; overflow: auto; max-height: 70vh; background: #000; touch-action: pan-x; }
.live .frame img { display: block; width: 100%; user-select: none; -webkit-user-select: none; }
.live .frame.zoomed img { width: 250%; }
.live .frame[hidden] { display: none; }
.live .zoom { margin-bottom: 16px; }
.live .row button { flex: 1 1 4rem; }
`;

/** The page's script: frames onto the picture, taps and drags back as clicks and scrolls. */
export const LIVE_JS = `(function () {
  var main = document.querySelector("main.live");
  var img = document.getElementById("screen");
  var frame = document.getElementById("frame");
  var status = document.getElementById("status");
  var error = document.getElementById("error");
  var proto = location.protocol === "https:" ? "wss://" : "ws://";
  var ws = new WebSocket(proto + location.host + main.dataset.socket);
  function say(text) { status.textContent = text; status.hidden = !text; }
  function out(m) { if (ws.readyState === 1) ws.send(JSON.stringify(m)); }
  function finish(text) {
    say(text);
    frame.hidden = true;
    setTimeout(function () { if (window.JobFinder) window.JobFinder.done(); }, 1500);
  }
  ws.onmessage = function (e) {
    var m = JSON.parse(e.data);
    if (m.t === "frame") {
      var url = "data:image/jpeg;base64," + m.data;
      img.src = url;
      frame.hidden = false;
      say("");
    } else if (m.t === "opening") say("Opening the window on the server… it fills the form in again first, which can take a minute.");
    else if (m.t === "done") finish("✅ Sent. The site confirmed it.");
    else if (m.t === "closed") { say("The window closed. It's still waiting for you; open this again to carry on."); frame.hidden = true; }
    else if (m.t === "error") error.textContent = m.message;
  };
  ws.onclose = function () { if (!status.textContent) say("Disconnected. Close and open this again."); };

  // A tap clicks there; a drag scrolls the page by as much.
  var start = null;
  img.addEventListener("pointerdown", function (e) { start = { x: e.clientX, y: e.clientY, t: Date.now() }; });
  img.addEventListener("pointerup", function (e) {
    if (!start) return;
    var dy = start.y - e.clientY, dx = start.x - e.clientX;
    var r = img.getBoundingClientRect();
    if (Math.abs(dy) < 10 && Math.abs(dx) < 10) {
      out({ t: "tap", x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height });
    } else if (Math.abs(dy) > Math.abs(dx)) {
      out({ t: "scroll", dy: Math.round(dy * (img.naturalHeight / r.height)) });
    }
    start = null;
  });
  img.addEventListener("dragstart", function (e) { e.preventDefault(); });

  document.getElementById("type").addEventListener("submit", function (e) {
    e.preventDefault();
    var box = document.getElementById("text");
    if (box.value) out({ t: "text", text: box.value });
    box.value = "";
  });
  document.querySelectorAll("[data-key]").forEach(function (b) {
    b.addEventListener("click", function () { out({ t: "key", key: b.dataset.key }); });
  });
  document.getElementById("zoom").addEventListener("click", function (e) {
    var on = frame.classList.toggle("zoomed");
    e.target.textContent = on ? "Zoom out" : "Zoom in";
  });
  document.getElementById("back").addEventListener("click", function () { out({ t: "back" }); });
  document.getElementById("close").addEventListener("click", function () { out({ t: "close" }); });
})();
`;
