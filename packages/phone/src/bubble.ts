/**
 * Bubble pages (PLAN-phone.md, "Server side"): what a note's bubble shows, as
 * server-rendered HTML. No React: a small `html` tagged template that escapes whatever
 * it's given unless it's already `Html`. The pages load htmx and its WebSocket extension
 * from /phone/static/ (vendored from npm, no CDN) and talk to the server over the bubble's
 * own socket: a form is sent as htmx's JSON (`ws-send`), and the server answers with
 * fragments that replace elements by id (`hx-swap-oob`).
 *
 * A form whose note is done answers with a fragment marked `data-done`; the page's script
 * turns that into `JobFinder.done()`, the app's bridge, which closes the bubble. In a
 * normal browser the page just shows it's done.
 */
import { createRequire } from "node:module";
import { answerSend, applicationSend, choicesOf, hostOf, type QuestionRow } from "./notes.ts";
import type { DraftAnswer } from "@jf/apply";
import { LIVE_CSS, LIVE_JS, livePath } from "./live.ts";
import type { Note, NoteAction } from "./protocol.ts";

/** HTML that's safe as is: built by `html`, or trusted with `raw`. */
export class Html {
  constructor(readonly value: string) {}
  toString() {
    return this.value;
  }
}

type Part = Html | string | number | boolean | null | undefined | readonly Part[];

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

const part = (v: Part): string => {
  if (v instanceof Html) return v.value;
  if (Array.isArray(v)) return v.map(part).join("");
  if (v === null || v === undefined || v === false || v === true) return "";
  return escapeHtml(String(v));
};

/** A template whose values are escaped (text and attribute values alike), except `Html` ones; lists are joined. */
export function html(strings: TemplateStringsArray, ...values: Part[]): Html {
  let out = strings[0]!;
  values.forEach((v, i) => (out += part(v) + strings[i + 1]!));
  return new Html(out);
}

/** Markup you trust as it is. */
export const raw = (s: string) => new Html(s);

/** The whole question, as a bubble shows it, with the applications stopped on it. */
export interface QuestionDetail extends QuestionRow {
  askers: { title: string; company: string }[];
}

/** An application, as its bubble shows it: the job and what the form was filled with. */
export interface ApplicationDetail {
  id: string;
  title: string;
  company: string;
  /** Where it was sent. */
  url: string | null;
  answers: { question: string; answer: string }[];
  /** What stopped it, as the application page says. */
  reason: string | null;
  /** The handoff waiting for you (captcha, finish, account…), if any. */
  kind: string | null;
  /** Screenshots taken along the way (file names), last first. */
  screenshots: string[];
}

/** A screenshot of an application, served by the phone server (signed in like the page). */
export const shotPath = (applicationId: string, file: string) => `/phone/shot/${applicationId}/${encodeURIComponent(file)}`;

/** The last screenshots, newest first: tap one for full size. */
function shots(a: ApplicationDetail, n = 3) {
  if (!a.screenshots.length) return null;
  const label = (f: string) => f.replace(/^\d+-(site-)?|\.png$/g, "").replace(/-/g, " ");
  return html`<section><h2>What the page showed</h2><div class="shots">${a.screenshots.slice(0, n).map(
    (f) => html`<a href="${shotPath(a.id, f)}"><img src="${shotPath(a.id, f)}" alt="${label(f)}" loading="lazy"><span>${label(f)}</span></a>`,
  )}</div></section>`;
}

export interface BubbleView {
  noteId: string;
  /** The note as the phones have it now; null once it's done (answered elsewhere, dismissed…). */
  note: Note | null;
  question?: QuestionDetail | null;
  application?: ApplicationDetail | null;
  /** A question's answer from "Write with AI", put in its box (or why there's none). */
  draft?: DraftAnswer;
  /** The web app (APP_URL), for "Open in job-finder". */
  appUrl: string;
}

/** The address of a note's own socket. */
export const bubbleSocketPath = (noteId: string) => `/phone/bubble/${encodeURIComponent(noteId)}/ws`;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** A form sent over the bubble's socket: the action's `send`, verbatim, plus what's typed into `value`. */
function actForm(send: Record<string, unknown>, label: string, o: { fields?: Html; primary?: boolean; busy?: string } = {}) {
  return html`<form class="act" ws-send>
  <input type="hidden" name="send" value="${JSON.stringify(send)}">
  ${o.fields}
  <button type="submit"${raw(o.primary ? ' class="primary"' : "")}${o.busy ? html` data-busy="${o.busy}"` : null}>${label}</button>
</form>`;
}

/** A note's own buttons and reply boxes as forms; links as links. The bubble itself isn't offered from inside it. */
function noteActions(actions: NoteAction[]) {
  return actions.map((a, i) => {
    if (a.open === "bubble") return null;
    if (a.open) return html`<a class="button" href="${a.open.url}">${a.label}</a>`;
    if (!a.send) return null;
    if (!a.input) return actForm(a.send, a.label, { primary: i === 0 });
    const list = a.input.choices?.length ? `choices-${i}` : null;
    const fields = html`<input name="value" required maxlength="5000" placeholder="${a.input.placeholder}" aria-label="${a.input.placeholder || a.label}"${raw(list ? ` list="${list}"` : "")}>
  ${list ? html`<datalist id="${list}">${a.input.choices!.map((c) => html`<option value="${c}">`)}</datalist>` : null}`;
    return actForm(a.send, a.label.replace(/…$/, ""), { fields });
  });
}

const status = (note: Note | null) => (note?.status ? html`<p class="status">${note.status}</p>` : null);
const error = html`<p id="error" class="error" role="alert"></p>`;
const foot = (href: string, label = "Open in job-finder") => html`<p class="foot"><a href="${href}">${label}</a></p>`;

function questionContent(note: Note, q: QuestionDetail, appUrl: string, draft?: DraftAnswer) {
  const choices = choicesOf(q.options);
  const drafted = draft?.answer ?? "";
  const askers = q.askers.length ? q.askers : q.company && q.jobTitle ? [{ company: q.company, title: q.jobTitle }] : [];
  let form: Html;
  if (q.kind === "file") {
    form = html`<p>This one needs a file (a document or a certificate). Upload it in job-finder: it's saved with your answers and used from then on.</p>
<p><a class="button primary" href="${appUrl}/applications">Upload in job-finder</a></p>`;
  } else {
    const field =
      choices.length > 0
        ? html`<select id="value" name="value" required>
  <option value="" disabled${raw(drafted && choices.includes(drafted) ? "" : " selected")}>Choose…</option>
  ${choices.map((c) => html`<option${raw(c === drafted ? " selected" : "")}>${c}</option>`)}
</select>`
        : q.kind === "number"
          ? html`<input id="value" name="value" required inputmode="decimal" autocomplete="off" value="${drafted}">`
          : html`<textarea id="value" name="value" required rows="${drafted ? 10 : 4}" maxlength="5000">${drafted}</textarea>`;
    const said = !draft
      ? null
      : draft.answer === null
        ? html`<p class="status">No answer from your profile: ${draft.reason}</p>`
        : html`<p class="status">AI draft from your profile${draft.basis ? html`: ${draft.basis}` : null}. Check it, edit it if needed, then save.</p>`;
    form = actForm(answerSend(q.id), "Save answer", {
      primary: true,
      fields: html`<label for="value">Your answer${choices.length ? null : html` <span class="muted">(saved to your profile for next time)</span>`}</label>
  ${field}`,
    });
    form = html`${said}${form}${actForm({ do: "draft", note: note.id, question: q.id }, drafted ? "Write it again" : "Write with AI", { busy: "Writing…" })}`;
  }
  return html`<p class="eyebrow">Question · asked ${q.timesAsked === 1 ? "once" : `${q.timesAsked} times`}</p>
<h1>${q.question}</h1>
${
  askers.length
    ? html`<section><h2>Asked by</h2><ul>${askers.map((a) => html`<li><strong>${a.company}</strong> · ${a.title}</li>`)}</ul></section>`
    : null
}
${status(note)}
${form}
${error}
${foot(`${appUrl}/applications`)}`;
}

function confirmContent(note: Note, a: ApplicationDetail, appUrl: string) {
  const host = hostOf(a.url);
  return html`<p class="eyebrow">${a.company}</p>
<h1>Did it go through?</h1>
<p><strong>${a.title}</strong>. Submit was pressed, but ${host || "the site"} never showed that it got it. If you got an email from them, or it's in your account there, it went through.</p>
${a.url ? html`<p><a href="${a.url}">${host || a.url}</a></p>` : null}
${status(note)}
<div class="row">
${actForm(applicationSend("confirm", "confirm", a.id), "It went through", { primary: true })}
${actForm(applicationSend("confirm", "retry", a.id), "It didn't")}
</div>
${error}
${shots(a, 1)}
${
  a.answers.length
    ? html`<details><summary>What was sent (${plural(a.answers.length, "field")})</summary><dl>${a.answers.map(
        (x) => html`<dt>${x.question}</dt><dd>${x.answer}</dd>`,
      )}</dl></details>`
    : null
}
${foot(`${appUrl}/applications/${a.id}`)}`;
}

const HANDOFF_TITLE: Record<string, string> = {
  captcha: "Solve a captcha",
  account: "Sign in once",
  finish: "Finish this one",
};
const HANDOFF_WHAT: Record<string, string> = {
  captcha: "The site showed a captcha, so it wasn't sent. Open its window here and solve it; it's filled in again first, and you submit.",
  account: "The site wants an account. Open it here and sign in (or sign up) once; the session is kept and the application runs again by itself.",
  finish: "It got stuck on a step it couldn't do. Open the window here: it's filled in as far as it got, you do the rest and submit.",
};

/** A stopped application that needs you in its window: what happened, the screenshots, and the window itself, here. */
function handoffContent(note: Note, a: ApplicationDetail, appUrl: string) {
  const kind = a.kind ?? "finish";
  return html`<p class="eyebrow">${a.company}</p>
<h1>${HANDOFF_TITLE[kind] ?? "Your turn"}</h1>
<p><strong>${a.title}</strong>. ${HANDOFF_WHAT[kind] ?? ""}</p>
${a.reason ? html`<p class="muted">${a.reason}</p>` : null}
${status(note)}
<p><a class="button primary" href="${livePath(a.id)}">Open it here</a></p>
<div class="row">${actForm(applicationSend(kind, "submitted", a.id), "I applied myself")}</div>
${error}
${shots(a)}
${foot(`${appUrl}/applications/${a.id}`)}`;
}

/** Any other note (and the test one): its text, its own buttons and reply boxes, and its link. */
function noteContent(note: Note, appUrl: string) {
  const isTest = note.id.startsWith("test:");
  const link = typeof note.tap === "object" ? note.tap.url : appUrl;
  return html`<p class="eyebrow">${isTest ? "Test" : note.channel === "news" ? "News" : "Needs you"}</p>
<h1>${note.title}</h1>
${note.body ? html`<p>${note.body}</p>` : null}
${isTest ? html`<p class="muted">This page comes from the server and talks to it over its own socket: a reply updates it in place, and "Got it" closes it.</p>` : null}
${status(note)}
${noteActions(note.actions)}
${error}
${foot(link)}`;
}

function doneContent(message: string) {
  return html`<p class="done">${message}</p><p class="muted">Nothing left to do here.</p>`;
}

/** The part of the page a fragment replaces. */
function page(v: BubbleView, oob = false) {
  const swap = raw(oob ? ' hx-swap-oob="true"' : "");
  const n = v.note;
  if (!n) return html`<div id="page"${swap} data-done="1">${doneContent("✅ Done")}</div>`;
  const content =
    n.id.startsWith("question:") && v.question
      ? questionContent(n, v.question, v.appUrl, v.draft)
      : n.id.startsWith("confirm:") && v.application
        ? confirmContent(n, v.application, v.appUrl)
        : /^(captcha|account|finish):/.test(n.id) && v.application
          ? handoffContent(n, v.application, v.appUrl)
          : noteContent(n, v.appUrl);
  return html`<div id="page"${swap}>${content}</div>`;
}

/** A bubble page. */
export function bubblePage(v: BubbleView): string {
  const title = v.note?.title ?? "job-finder";
  return `<!doctype html>${html`<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="htmx-config" content='{"includeIndicatorStyles":false,"allowEval":false}'>
<title>${title}</title>
<link rel="stylesheet" href="/phone/static/bubble.css">
<script src="/phone/static/htmx.min.js"></script>
<script src="/phone/static/ws.js"></script>
<script src="/phone/static/bubble.js"></script>
</head>
<body>
<main hx-ext="ws" ws-connect="${bubbleSocketPath(v.noteId)}">
<p id="offline" class="offline" hidden>Reconnecting…</p>
${page(v)}
</main>
</body>
</html>
`}`;
}

/** After an action, the note still there: the page again, as it is now. */
export const pageFragment = (v: BubbleView) => page(v, true).value;

/** The note is done (by this form, or anywhere else): the page says so, marked for the app to close it. */
export const doneFragment = (message: string) => html`<div id="page" hx-swap-oob="true" data-done="1">${doneContent(message)}</div>`.value;

/** An action that didn't work: said under the form, which stays as it was. */
export const errorFragment = (message: string) => html`<p id="error" class="error" role="alert" hx-swap-oob="true">${message}</p>`.value;

/** A page for anything that isn't a bubble: not signed in, not found. */
export function messagePage(title: string, message: string): string {
  return `<!doctype html>${html`<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${title}</title><link rel="stylesheet" href="/phone/static/bubble.css"></head>
<body><main><h1>${title}</h1><p>${message}</p></main></body></html>
`}`;
}

/**
 * The pages' look: the Android app's (Material 3, its indigo fallback palette in
 * apps/android/.../res/values/colors.xml), so a bubble feels like part of it. An 8px grid,
 * 12px corners, pill buttons (tonal, the first one filled) at least 48px tall, light or dark
 * like the phone.
 */
const CSS = `:root {
  color-scheme: light dark;
  --bg: #fbf8ff; --fg: #1b1b21; --muted: #46464f; --line: #c7c5d0; --outline: #767680;
  --surface-1: #f5f2fa; --surface-2: #efedf4; --surface-3: #e4e1e9;
  --primary: #4355b9; --on-primary: #ffffff; --primary-container: #dee0ff; --on-primary-container: #00105c;
  --tonal: #e0e1f9; --on-tonal: #181a2c;
  --ok: #1e6c3a; --bad-container: #ffdad6; --on-bad-container: #410002;
  --chevron: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='%2346464f' d='M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z'/%3E%3C/svg%3E");
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #131318; --fg: #e4e1e9; --muted: #c7c5d0; --line: #46464f; --outline: #90909a;
    --surface-1: #1b1b21; --surface-2: #1f1f25; --surface-3: #2a292f;
    --primary: #bac3ff; --on-primary: #08218a; --primary-container: #293ca0; --on-primary-container: #dee0ff;
    --tonal: #434659; --on-tonal: #e0e1f9;
    --ok: #8cd5a0; --bad-container: #93000a; --on-bad-container: #ffdad6;
    --chevron: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='%23c7c5d0' d='M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z'/%3E%3C/svg%3E");
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--bg); color: var(--fg); -webkit-tap-highlight-color: transparent;
  font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif; }
main { max-width: 40rem; margin: 0 auto; padding: 16px 16px 24px; overflow-wrap: anywhere; }
h1 { font-size: 1.375rem; line-height: 1.75rem; font-weight: 600; margin: 0 0 16px; }
h2 { font-size: .875rem; line-height: 1.25rem; font-weight: 600; color: var(--primary); margin: 24px 0 8px; }
p { margin: 0 0 16px; }
strong { font-weight: 600; }
a { color: var(--primary); font-weight: 500; text-underline-offset: 2px; }
ul { list-style: none; margin: 0 0 16px; padding: 0; border-radius: 12px; overflow: hidden; }
li { padding: 12px 16px; background: var(--surface-2); }
li + li { margin-top: 2px; }
.eyebrow { display: inline-block; font-size: .75rem; line-height: 1rem; font-weight: 600; letter-spacing: .02em;
  padding: 4px 12px; border-radius: 8px; background: var(--tonal); color: var(--on-tonal); margin: 0 0 12px; }
.muted { color: var(--muted); font-size: .875rem; }
.status { padding: 12px 16px; border-radius: 12px; background: var(--primary-container); color: var(--on-primary-container); font-weight: 500; }
.error { padding: 12px 16px; border-radius: 12px; background: var(--bad-container); color: var(--on-bad-container); }
.error:empty { display: none; }
#page[data-done] { text-align: center; padding-top: 32px; }
.done { font-size: 1.375rem; line-height: 1.75rem; font-weight: 600; color: var(--ok); margin: 0 0 8px; }
.offline { margin: 0 0 16px; padding: 8px 16px; border-radius: 8px; background: var(--surface-3); color: var(--muted); font-size: .875rem; text-align: center; }
.offline[hidden] { display: none; }
form.act { margin: 0 0 16px; display: flex; flex-direction: column; gap: 8px; }
.row { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 16px; }
.row form.act { flex: 1 1 9rem; margin: 0; }
.row button { padding-left: 16px; padding-right: 16px; }
label { font-size: .875rem; font-weight: 600; margin-top: 8px; }
input, select, textarea { font: inherit; color: inherit; width: 100%; min-height: 48px; padding: 12px 16px;
  border: 1px solid var(--outline); border-radius: 12px; background: var(--surface-1); }
input:focus, select:focus, textarea:focus { outline: 2px solid var(--primary); outline-offset: -1px; border-color: var(--primary); }
select { appearance: none; -webkit-appearance: none; padding-right: 48px; background: var(--chevron) no-repeat right 12px center / 24px, var(--surface-1); }
textarea { resize: vertical; }
button, .button { display: inline-flex; align-items: center; justify-content: center; min-height: 48px; padding: 10px 24px;
  border: 0; border-radius: 24px; background: var(--tonal); color: var(--on-tonal); cursor: pointer;
  font: inherit; font-size: .9375rem; font-weight: 600; letter-spacing: .01em; text-align: center; text-decoration: none; }
button.primary, .button.primary { background: var(--primary); color: var(--on-primary); }
button:active, .button:active { filter: brightness(.92); }
button:focus-visible, .button:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
button:disabled { opacity: .5; cursor: default; }
details { margin: 16px 0; padding: 0 16px; border-radius: 12px; background: var(--surface-2); }
summary { display: flex; align-items: center; justify-content: space-between; min-height: 48px; cursor: pointer; font-weight: 500; list-style: none; }
summary::-webkit-details-marker { display: none; }
summary::after { content: ""; flex: none; width: 24px; height: 24px; margin-left: 8px; background: var(--chevron) no-repeat center / 24px; }
details[open] summary::after { transform: rotate(180deg); }
dl { margin: 0; padding: 0 0 8px; }
dt { font-size: .8125rem; color: var(--muted); }
dd { margin: 0 0 12px; }
.foot { margin: 24px 0 0; padding-top: 16px; border-top: 1px solid var(--line); font-size: .9375rem; }
.foot a { display: inline-flex; align-items: center; min-height: 48px; }
.shots { display: grid; gap: 8px; margin: 0 0 16px; }
.shots a { display: grid; gap: 4px; font-weight: 400; font-size: .8125rem; color: var(--muted); text-decoration: none; }
.shots img { width: 100%; border: 1px solid var(--line); border-radius: 12px; }
`;

/** The page's script: no double sends, a form usable again after an error, and closing once done. */
const JS = `(function () {
  var closing = false;
  function closeIfDone() {
    if (closing || !document.querySelector("[data-done]")) return;
    closing = true;
    // Long enough to read what happened; the app closes the bubble.
    setTimeout(function () { if (window.JobFinder) window.JobFinder.done(); }, 1200);
  }
  function buttons(root, on) {
    root.querySelectorAll("button").forEach(function (b) {
      if (on) { b.disabled = false; if (b.dataset.label) b.textContent = b.dataset.label; }
      else { b.dataset.label = b.textContent; b.textContent = b.dataset.busy || "Sending…"; b.disabled = true; }
    });
  }
  document.addEventListener("DOMContentLoaded", closeIfDone);
  document.addEventListener("htmx:wsConfigSend", function (e) {
    if (e.detail.errors && e.detail.errors.length) return;
    var error = document.getElementById("error");
    if (error) error.textContent = "";
    buttons(document, false);
  });
  document.addEventListener("htmx:wsAfterMessage", function () {
    var error = document.getElementById("error");
    if (error && error.textContent) buttons(document, true);
    closeIfDone();
  });
  document.addEventListener("htmx:wsClose", function () { var o = document.getElementById("offline"); if (o) o.hidden = false; });
  document.addEventListener("htmx:wsOpen", function () { var o = document.getElementById("offline"); if (o) o.hidden = true; });
})();
`;

const require = createRequire(import.meta.url);

/** What /phone/static/ serves: htmx and its WebSocket extension from npm, and the page's CSS and script. */
export const staticFiles: Record<string, { type: string; file?: string; body?: string }> = {
  "htmx.min.js": { type: "text/javascript; charset=utf-8", file: require.resolve("htmx.org/dist/htmx.min.js") },
  "ws.js": { type: "text/javascript; charset=utf-8", file: require.resolve("htmx-ext-ws/dist/ws.min.js") },
  "bubble.css": { type: "text/css; charset=utf-8", body: CSS },
  "bubble.js": { type: "text/javascript; charset=utf-8", body: JS },
  "live.css": { type: "text/css; charset=utf-8", body: LIVE_CSS },
  "live.js": { type: "text/javascript; charset=utf-8", body: LIVE_JS },
};
