import type { Handoff } from "@jf/db";
import { describe, expect, it } from "vitest";
import { diffNotes } from "./diff.ts";
import { handoffNote, newsNote, questionNote, renderNotes, type HandoffRow, type QuestionRow } from "./notes.ts";

const o = { appUrl: "http://jf.local" };
const q = (over: Partial<QuestionRow> = {}): QuestionRow => ({
  id: "7f3a",
  question: "Are you willing to relocate?",
  kind: "select",
  options: ["Yes", "No"],
  timesAsked: 3,
  jobTitle: "Senior Backend Engineer",
  company: "Acme",
  ...over,
});
const handoff = (kind: Handoff["kind"], over: Partial<Handoff> = {}): HandoffRow => ({
  id: "app1",
  title: "Backend Engineer",
  company: "Acme",
  handoff: { kind, url: "https://jobs.acme.com/1", note: "Couldn't find the way", state: "waiting", at: "2026-11-12T10:00:00Z", ...over },
});

describe("question notes", () => {
  it("two choices: a button each plus a reply box", () => {
    const n = questionNote(q(), o);
    expect(n).toMatchObject({ id: "question:7f3a", channel: "needs-you", title: "Acme: Are you willing to relocate?", body: "Senior Backend Engineer · asked 3 times" });
    expect(n.actions).toEqual([
      { label: "Yes", send: { do: "answer", note: "question:7f3a", question: "7f3a", value: "Yes" } },
      { label: "No", send: { do: "answer", note: "question:7f3a", question: "7f3a", value: "No" } },
      { label: "Other…", input: { placeholder: "Your answer" }, send: { do: "answer", note: "question:7f3a", question: "7f3a" } },
    ]);
    // Tapping it opens its bubble: the whole question and a form.
    expect(n).toMatchObject({ bubble: { href: "/phone/bubble/question:7f3a" }, tap: "bubble" });
  });

  it("more choices, or none: one reply box, with the choices as smart replies", () => {
    expect(questionNote(q({ options: ["A", "B", "C", "on", "A"] }), o).actions).toEqual([
      { label: "Answer", input: { placeholder: "Your answer", choices: ["A", "B", "C"] }, send: { do: "answer", note: "question:7f3a", question: "7f3a" } },
    ]);
    expect(questionNote(q({ kind: "number", options: [], company: null, jobTitle: null, timesAsked: 1 }), o)).toMatchObject({
      title: "Are you willing to relocate?",
      body: "asked once",
      actions: [{ label: "Answer", input: { placeholder: "A number" } }],
    });
  });

  it("a file can't be answered from the notification: it opens the app", () => {
    expect(questionNote(q({ kind: "file", options: [] }), o).actions).toEqual([{ label: "Upload in the app", open: { url: "http://jf.local/applications" } }]);
  });
});

describe("handoff notes", () => {
  it("confirm: it went through, or it didn't", () => {
    const n = handoffNote(handoff("confirm"), o)!;
    expect(n).toMatchObject({ id: "confirm:app1", title: "Acme: did it go through?", bubble: { href: "/phone/bubble/confirm:app1" }, tap: "bubble" });
    expect(n.body).toContain("jobs.acme.com");
    expect(n.actions.map((a) => a.send)).toEqual([
      { do: "confirm", note: "confirm:app1", application: "app1" },
      { do: "retry", note: "confirm:app1", application: "app1" },
    ]);
  });

  it("captcha, account, finish: open it on the computer, and say so once asked", () => {
    for (const kind of ["captcha", "account", "finish"] as const) {
      const n = handoffNote(handoff(kind), o)!;
      expect(n.id).toBe(`${kind}:app1`);
      expect(n.actions[0]).toEqual({ label: "Open on the computer", send: { do: "handoff", note: `${kind}:app1`, application: "app1" } });
    }
    const asked = handoffNote(handoff("captcha", { state: "requested" }), o)!;
    expect(asked.status).toBe("Opening on the computer…");
    expect(asked.actions.map((a) => a.label)).toEqual(["Details"]);
    // No bubble until the phone can show the worker's browser (phase 4).
    expect(asked).toMatchObject({ tap: { url: "http://jf.local/applications/app1" } });
    expect(asked.bubble).toBeUndefined();
  });

  it("manual: open the site, then say it's done", () => {
    expect(handoffNote(handoff("manual"), o)!.bubble).toBeUndefined();
    expect(handoffNote(handoff("manual"), o)!.actions).toEqual([
      { label: "Open", open: { url: "https://jobs.acme.com/1" } },
      { label: "Done", send: { do: "submitted", note: "manual:app1", application: "app1" } },
    ]);
  });

  it("questions are notes of their own", () => {
    expect(handoffNote(handoff("questions"), o)).toBeNull();
  });
});

describe("news and test notes", () => {
  it("news opens the application or is dismissed", () => {
    const n = newsNote({ id: "n1", kind: "news", note: { title: "Acme: interview invite", body: "Backend Engineer", url: "http://jf.local/applications/app1" } });
    expect(n).toMatchObject({ id: "news:n1", channel: "news", tap: { url: "http://jf.local/applications/app1" } });
    expect(n.actions).toEqual([
      { label: "Open", open: { url: "http://jf.local/applications/app1" } },
      { label: "Dismiss", send: { do: "dismiss", note: "news:n1", news: "n1" } },
    ]);
  });

  it("a test note takes a reply and then shows it", () => {
    const fresh = newsNote({ id: "t1", kind: "test", note: { title: "Test", body: "Hi" } });
    expect(fresh.actions.map((a) => a.label)).toEqual(["Got it", "Reply…", "Bubble"]);
    expect(fresh).toMatchObject({ bubble: { href: "/phone/bubble/test:t1" }, tap: "bubble" });
    expect(fresh.actions[2]).toEqual({ label: "Bubble", open: "bubble" });
    const replied = newsNote({ id: "t1", kind: "test", note: { title: "Test", body: "Hi", status: "You said: hey" } });
    expect(replied).toMatchObject({ status: "You said: hey", actions: [{ label: "Got it" }, { label: "Bubble" }] });
  });

  it("all together, in order", () => {
    const notes = renderNotes(
      { questions: [q()], handoffs: [handoff("questions"), handoff("confirm")], news: [{ id: "n1", kind: "news", note: { title: "t", body: "b" } }] },
      o,
    );
    expect(notes.map((n) => n.id)).toEqual(["question:7f3a", "confirm:app1", "news:n1"]);
  });
});

describe("diffNotes", () => {
  const a = questionNote(q(), o);
  const b = handoffNote(handoff("confirm"), o)!;

  it("shows new and changed notes, removes gone ones, leaves the rest", () => {
    expect(diffNotes([], [a, b])).toEqual({ show: [a, b], remove: [] });
    expect(diffNotes([a, b], [a, b])).toEqual({ show: [], remove: [] });
    expect(diffNotes([a, b], [b])).toEqual({ show: [], remove: ["question:7f3a"] });
    const changed = { ...a, body: "asked 4 times" };
    expect(diffNotes([a, b], [changed, b])).toEqual({ show: [changed], remove: [] });
  });

  it("compares content, not how the object was built", () => {
    const reordered = Object.fromEntries(Object.entries(a).reverse()) as typeof a;
    expect(diffNotes([a], [reordered]).show).toEqual([]);
  });
});
