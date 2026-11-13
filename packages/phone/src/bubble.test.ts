import { describe, expect, it } from "vitest";
import { bubblePage, doneFragment, errorFragment, html, pageFragment, raw, type BubbleView, type QuestionDetail } from "./bubble.ts";
import { handoffNote, newsNote, questionNote } from "./notes.ts";

const o = { appUrl: "http://jf.local" };
const q = (over: Partial<QuestionDetail> = {}): QuestionDetail => ({
  id: "7f3a",
  question: "Are you willing to relocate?",
  kind: "select",
  options: ["Yes", "No"],
  timesAsked: 3,
  jobTitle: "Senior Backend Engineer",
  company: "Acme",
  askers: [
    { title: "Senior Backend Engineer", company: "Acme" },
    { title: "Platform Engineer", company: "Globex" },
  ],
  ...over,
});
const questionView = (over: Partial<QuestionDetail> = {}): BubbleView => {
  const detail = q(over);
  return { noteId: `question:${detail.id}`, note: questionNote(detail, o), question: detail, appUrl: o.appUrl };
};
/** The hidden `send` of every form on a page, as the server will read it back. */
const sends = (page: string) =>
  [...page.matchAll(/name="send" value="([^"]*)"/g)].map((m) => JSON.parse(m[1]!.replaceAll("&quot;", '"').replaceAll("&amp;", "&")));

describe("html", () => {
  it("escapes text and attribute values, but not Html", () => {
    const evil = `<script>alert("x")</script> & 'quotes'`;
    expect(html`<p title="${evil}">${evil}</p>`.value).toBe(
      "<p title=\"&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;quotes&#39;\">&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;quotes&#39;</p>",
    );
    expect(html`<div>${html`<b>${"<i>"}</b>`}${raw("<br>")}</div>`.value).toBe("<div><b>&lt;i&gt;</b><br></div>");
  });

  it("joins lists, and leaves out null, undefined and booleans", () => {
    expect(html`<ul>${["a<", "b"].map((x) => html`<li>${x}</li>`)}</ul>`.value).toBe("<ul><li>a&lt;</li><li>b</li></ul>");
    expect(html`${null}${undefined}${false}${true}${0}`.value).toBe("0");
  });
});

describe("bubble pages", () => {
  it("load htmx from this server and connect to the note's own socket; no token anywhere", () => {
    const page = bubblePage(questionView());
    expect(page.startsWith("<!doctype html>")).toBe(true);
    expect(page).toContain('<script src="/phone/static/htmx.min.js"></script>');
    expect(page).toContain('<script src="/phone/static/ws.js"></script>');
    expect(page).toContain('hx-ext="ws" ws-connect="/phone/bubble/question%3A7f3a/ws"');
    expect(page).not.toMatch(/https?:\/\/(unpkg|cdn)/);
  });

  it("question with choices: the whole question, the jobs asking it, and a dropdown", () => {
    const page = bubblePage(questionView({ options: ["Yes", "No", "Only for remote", "on", "Yes"] }));
    expect(page).toContain("<h1>Are you willing to relocate?</h1>");
    expect(page).toContain("asked 3 times");
    expect(page).toContain("<li><strong>Acme</strong> · Senior Backend Engineer</li>");
    expect(page).toContain("<li><strong>Globex</strong> · Platform Engineer</li>");
    expect(page).toContain('<select id="value" name="value" required>');
    expect([...page.matchAll(/<option>([^<]*)<\/option>/g)].map((m) => m[1])).toEqual(["Yes", "No", "Only for remote"]);
    expect(page).not.toContain("<textarea");
    expect(page).toContain("ws-send");
    expect(sends(page)).toEqual([
      { do: "answer", note: "question:7f3a", question: "7f3a" },
      { do: "draft", note: "question:7f3a", question: "7f3a" },
    ]);
    expect(page).toContain('<p id="error" class="error" role="alert"></p>');
  });

  it("question without choices: a text box (a number field for numbers); with no askers, the last job", () => {
    const free = bubblePage(questionView({ kind: "text", options: [], askers: [] }));
    expect(free).toContain('<textarea id="value" name="value" required');
    expect(free).not.toContain("<select");
    expect(free).toContain("<li><strong>Acme</strong> · Senior Backend Engineer</li>");
    expect(bubblePage(questionView({ kind: "number", options: [] }))).toContain('inputmode="decimal"');
  });

  it("a file question says to upload it in the web app, with no form", () => {
    const page = bubblePage(questionView({ kind: "file", options: [] }));
    expect(page).toContain("Upload it in job-finder");
    expect(page).toContain('href="http://jf.local/applications"');
    expect(page).not.toContain("ws-send");
  });

  it("question text from a site is escaped", () => {
    const page = bubblePage(questionView({ question: '<img src=x onerror="alert(1)">', options: ['"><script>'] }));
    expect(page).not.toContain("<img src=x");
    expect(page).not.toContain('"><script>');
    expect(page).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });

  it("confirm: what was sent, and It went through / It didn't", () => {
    const row = {
      id: "app1",
      title: "Backend Engineer",
      company: "Acme",
      handoff: { kind: "confirm" as const, url: "https://jobs.acme.com/1", note: "", state: "waiting" as const, at: "2026-11-12T10:00:00Z" },
    };
    const page = bubblePage({
      noteId: "confirm:app1",
      note: handoffNote(row, o),
      application: {
        id: "app1",
        title: "Backend Engineer",
        company: "Acme",
        url: "https://jobs.acme.com/1",
        answers: [{ question: "Email", answer: "me@x.com" }],
        reason: null,
        kind: "confirm",
        screenshots: ["02-site-after-submit.png"],
      },
      appUrl: o.appUrl,
    });
    expect(page).toContain("<h1>Did it go through?</h1>");
    expect(page).toContain("jobs.acme.com");
    expect(page).toContain("What was sent (1 field)");
    expect(page).toContain("<dt>Email</dt><dd>me@x.com</dd>");
    expect(sends(page)).toEqual([
      { do: "confirm", note: "confirm:app1", application: "app1" },
      { do: "retry", note: "confirm:app1", application: "app1" },
    ]);
    expect(page).toContain('href="http://jf.local/applications/app1"');
  });

  it("test: the note's reply box and Got it as forms, no button for the bubble itself", () => {
    const note = newsNote({ id: "t1", kind: "test", note: { title: "Test from Settings", body: "Hi" } });
    const page = bubblePage({ noteId: note.id, note, appUrl: o.appUrl });
    expect(page).toContain("<h1>Test from Settings</h1>");
    expect(page).toContain('placeholder="Say something"');
    expect(sends(page)).toEqual([
      { do: "dismiss", note: "test:t1", news: "t1" },
      { do: "test", note: "test:t1", news: "t1" },
    ]);
    expect(page).not.toContain(">Bubble<");
  });

  it("captcha: what happened, the screenshots and the live view here; the in-bubble open isn't offered again", () => {
    const note = handoffNote(
      { id: "app2", title: "Engineer", company: "Initech", handoff: { kind: "captcha", url: "https://x.io", note: "A captcha", state: "waiting", at: "" } },
      o,
    )!;
    const page = bubblePage({
      noteId: note.id,
      note: { ...note, status: "Opening…" },
      application: { id: "app2", title: "Engineer", company: "Initech", url: "https://x.io", answers: [], reason: "Ashby showed a captcha", kind: "captcha", screenshots: ["02-site-captcha-on-submit.png", "01-site-review.png"] },
      appUrl: o.appUrl,
    });
    expect(page).toContain("<h1>Solve a captcha</h1>");
    expect(page).toContain("Ashby showed a captcha");
    expect(page).toContain('<p class="status">Opening…</p>');
    expect(page).toContain('<a class="button primary" href="/phone/live/app2">Open it here</a>');
    expect(page).toContain('src="/phone/shot/app2/02-site-captcha-on-submit.png"');
    expect(sends(page)).toEqual([{ do: "submitted", note: "captcha:app2", application: "app2" }]);
  });

  it("any other note: its text, status, buttons and links", () => {
    const page = bubblePage({ noteId: "test:t1", note: { id: "test:t1", channel: "news", title: "Hello", body: "Hi", actions: [{ label: "Open", open: { url: "http://jf.local/x" } }], status: "Read" }, appUrl: o.appUrl });
    expect(page).toContain("<h1>Hello</h1>");
    expect(page).toContain('<p class="status">Read</p>');
    expect(page).toContain('<a class="button" href="http://jf.local/x">Open</a>');
  });

  it("a note that's gone: done at once", () => {
    const page = bubblePage({ noteId: "question:x", note: null, appUrl: o.appUrl });
    expect(page).toContain('data-done="1"');
    expect(page).toContain("<title>job-finder</title>");
  });
});

describe("fragments", () => {
  it("replace by id: the page, done, an error", () => {
    expect(pageFragment(questionView())).toMatch(/^<div id="page" hx-swap-oob="true">/);
    expect(doneFragment("✅ Saved: <Yes>")).toBe(
      '<div id="page" hx-swap-oob="true" data-done="1"><p class="done">✅ Saved: &lt;Yes&gt;</p><p class="muted">Nothing left to do here.</p></div>',
    );
    expect(errorFragment("Nope")).toBe('<p id="error" class="error" role="alert" hx-swap-oob="true">Nope</p>');
  });
});
