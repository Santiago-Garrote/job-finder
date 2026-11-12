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
}

export interface BubbleView {
  noteId: string;
  /** The note as the phones have it now; null once it's done (answered elsewhere, dismissed…). */
  note: Note | null;
  question?: QuestionDetail | null;
  application?: ApplicationDetail | null;
  /** The web app (APP_URL), for "Open in job-finder". */
  appUrl: string;
}

/** The address of a note's own socket. */
export const bubbleSocketPath = (noteId: string) => `/phone/bubble/${encodeURIComponent(noteId)}/ws`;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** A form sent over the bubble's socket: the action's `send`, verbatim, plus what's typed into `value`. */
function actForm(send: Record<string, unknown>, label: string, o: { fields?: Html; primary?: boolean } = {}) {
  return html`<form class="act" ws-send>
  <input type="hidden" name="send" value="${JSON.stringify(send)}">
  ${o.fields}
  <button type="submit"${raw(o.primary ? ' class="primary"' : "")}>${label}</button>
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

function questionContent(note: Note, q: QuestionDetail, appUrl: string) {
  const choices = choicesOf(q.options);
  const askers = q.askers.length ? q.askers : q.company && q.jobTitle ? [{ company: q.company, title: q.jobTitle }] : [];
  let form: Html;
  if (q.kind === "file") {
    form = html`<p>This one needs a file (a document or a certificate). Upload it in job-finder: it's saved with your answers and used from then on.</p>
<p><a class="button primary" href="${appUrl}/applications">Upload in job-finder</a></p>`;
  } else {
    const field =
      choices.length > 0
        ? html`<select id="value" name="value" required>
  <option value="" disabled selected>Choose…</option>
  ${choices.map((c) => html`<option>${c}</option>`)}
</select>`
        : q.kind === "number"
          ? html`<input id="value" name="value" required inputmode="decimal" autocomplete="off">`
          : html`<textarea id="value" name="value" required rows="4" maxlength="5000"></textarea>`;
    form = actForm(answerSend(q.id), "Save answer", {
      primary: true,
      fields: html`<label for="value">Your answer${choices.length ? null : html` <span class="muted">(saved to your profile for next time)</span>`}</label>
  ${field}`,
    });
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
${
  a.answers.length
    ? html`<details><summary>What was sent (${plural(a.answers.length, "field")})</summary><dl>${a.answers.map(
        (x) => html`<dt>${x.question}</dt><dd>${x.answer}</dd>`,
      )}</dl></details>`
    : null
}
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
      ? questionContent(n, v.question, v.appUrl)
      : n.id.startsWith("confirm:") && v.application
        ? confirmContent(n, v.application, v.appUrl)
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

const CSS = `:root {
  color-scheme: light dark;
  --bg: #ffffff; --fg: #17191c; --muted: #5d636b; --line: #dde1e6; --field: #f4f6f8;
  --brand: #2f5bd3; --brand-fg: #ffffff; --ok: #1d7a3e; --bad: #b3261e;
}
@media (prefers-color-scheme: dark) {
  :root { --bg: #121417; --fg: #e8eaed; --muted: #a0a6ae; --line: #2c3036; --field: #1d2025; --brand: #8aa8ff; --brand-fg: #0b1430; --ok: #7bd58f; --bad: #ff8a80; }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 40rem; margin: 0 auto; padding: 14px 16px 24px; overflow-wrap: anywhere; }
h1 { font-size: 1.2rem; line-height: 1.3; margin: 0 0 10px; }
h2 { font-size: .8rem; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin: 14px 0 4px; }
p { margin: 0 0 10px; }
ul { margin: 0 0 10px; padding-left: 1.1rem; }
a { color: var(--brand); }
.eyebrow { font-size: .8rem; color: var(--muted); margin-bottom: 4px; }
.muted { color: var(--muted); font-size: .9rem; }
.status { padding: 8px 10px; border-radius: 8px; background: var(--field); }
.error { color: var(--bad); }
.error:empty { display: none; }
.done { font-size: 1.15rem; font-weight: 600; color: var(--ok); margin-top: 8px; }
.offline { font-size: .85rem; color: var(--muted); }
form.act { margin: 0 0 10px; display: flex; flex-direction: column; gap: 8px; }
.row { display: flex; flex-wrap: wrap; gap: 8px; }
.row form.act { flex: 1 1 9rem; }
label { font-weight: 600; }
input, select, textarea { font: inherit; color: inherit; width: 100%; padding: 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--field); }
textarea { resize: vertical; }
button, .button { display: inline-block; text-align: center; text-decoration: none; font: inherit; font-weight: 600; min-height: 44px; padding: 10px 14px;
  border-radius: 10px; border: 1px solid var(--line); background: var(--field); color: var(--fg); cursor: pointer; }
button.primary, .button.primary { background: var(--brand); border-color: var(--brand); color: var(--brand-fg); }
button:disabled { opacity: .6; }
details { margin: 12px 0; }
summary { cursor: pointer; color: var(--muted); }
dl { margin: 8px 0 0; }
dt { font-size: .85rem; color: var(--muted); }
dd { margin: 0 0 8px; }
.foot { margin-top: 18px; font-size: .9rem; }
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
      else { b.dataset.label = b.textContent; b.textContent = "Sending…"; b.disabled = true; }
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
};
