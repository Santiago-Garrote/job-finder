/**
 * What should be on the phone right now, derived from what's already in the database
 * (PLAN-phone.md, "What the server sends"): unanswered questions, applications waiting on
 * you, and news. Nothing here is a new source of truth: a note goes away when its source
 * resolves, wherever that happened.
 *
 * Rendering is pure (rows in, notes out); the queries live in store.ts.
 */
import type { Handoff, PhoneNewsContent } from "@jf/db";
import type { Note, NoteAction, Send } from "./protocol.ts";

export interface QuestionRow {
  id: string;
  question: string;
  kind: string;
  options: string[];
  timesAsked: number;
  /** The job that asked it last. */
  jobTitle: string | null;
  company: string | null;
}

/** An application waiting on you (handoff not done), other than for questions. */
export interface HandoffRow {
  id: string;
  handoff: Handoff;
  title: string;
  company: string;
}

export interface NewsRow {
  id: string;
  kind: "news" | "test";
  note: PhoneNewsContent;
}

export interface NoteSources {
  questions: QuestionRow[];
  handoffs: HandoffRow[];
  news: NewsRow[];
}

export interface RenderOptions {
  /** The web app, for "Open" and taps (APP_URL). */
  appUrl: string;
}

/** A note's bubble page on the phone server (bubble.ts). */
export const bubbleHref = (noteId: string) => `/phone/bubble/${noteId}`;
/** Tapping the note opens its bubble (a full-screen page on the phone when bubbles are off). */
const withBubble = (id: string) => ({ bubble: { href: bubbleHref(id) }, tap: "bubble" as const });

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const send = (s: Send) => s as Record<string, unknown>;
/** A dropdown's real, distinct choices ("on" is a browser default for unlabelled options). */
export const choicesOf = (options: string[]) => [...new Set(options.map((o) => o.trim()).filter((o) => o && o !== "on"))];
export const hostOf = (url: string | null) => {
  try {
    return url ? new URL(url).hostname : "";
  } catch {
    return "";
  }
};

/** What answering a question sends: a button's carries its value, a reply box's comes typed. */
export const answerSend = (questionId: string, value?: string) =>
  send({ do: "answer", note: `question:${questionId}`, question: questionId, ...(value === undefined ? {} : { value }) });

/** What an application's button sends; `kind` is its note's (confirm, manual, captcha…). */
export const applicationSend = (kind: string, d: "confirm" | "retry" | "handoff" | "submitted", applicationId: string) =>
  send({ do: d, note: `${kind}:${applicationId}`, application: applicationId });

export function questionNote(q: QuestionRow, o: RenderOptions): Note {
  const id = `question:${q.id}`;
  const answer = (value?: string) => answerSend(q.id, value);
  const where = `${o.appUrl}/applications`;
  const asked = `asked ${q.timesAsked === 1 ? "once" : `${q.timesAsked} times`}`;
  const choices = choicesOf(q.options);

  let actions: NoteAction[];
  if (q.kind === "file") {
    // A file can't be picked from a notification.
    actions = [{ label: "Upload in the app", open: { url: where } }];
  } else if (choices.length >= 1 && choices.length <= 2) {
    actions = [
      ...choices.map((c) => ({ label: cut(c, 30), send: answer(c) })),
      { label: "Other…", input: { placeholder: "Your answer" }, send: answer() },
    ];
  } else {
    const placeholder = q.kind === "number" ? "A number" : "Your answer";
    actions = [{ label: "Answer", input: { placeholder, ...(choices.length ? { choices: choices.slice(0, 10) } : {}) }, send: answer() }];
    // Its bubble has "Write with AI": the answer from your profile, to check before saving.
    if (!choices.length && q.kind !== "number") actions.push({ label: "Write with AI", open: "bubble" });
  }
  return {
    id,
    channel: "needs-you",
    title: cut(q.company ? `${q.company}: ${q.question}` : q.question, 120),
    body: [q.jobTitle, asked].filter(Boolean).join(" · ") + (q.kind === "file" ? " · needs a file" : ""),
    actions,
    // The bubble has the whole question, who asks it, and a dropdown or a text box.
    ...withBubble(id),
  };
}

/** Null for question handoffs: their questions are notes of their own. */
export function handoffNote(a: HandoffRow, o: RenderOptions): Note | null {
  const h = a.handoff;
  if (h.kind === "questions") return null;
  const page = `${o.appUrl}/applications/${a.id}`;
  const app = (d: "confirm" | "retry" | "handoff" | "submitted") => applicationSend(h.kind, d, a.id);
  const base = { id: `${h.kind}:${a.id}`, channel: "needs-you" as const, tap: { url: page } };
  const host = hostOf(h.url);

  switch (h.kind) {
    case "confirm":
      return {
        ...base,
        // The bubble shows what was sent, with the same two buttons.
        ...withBubble(base.id),
        title: `${a.company}: did it go through?`,
        body: cut(`${a.title}: submit was pressed but ${host || "the site"} never confirmed it.`, 300),
        actions: [
          { label: "It went through", send: app("confirm") },
          { label: "It didn't", send: app("retry") },
        ],
      };
    case "manual":
      return {
        ...base,
        title: `${a.company}: apply yourself`,
        body: cut(`${a.title}: ${h.note}`, 300),
        actions: [
          { label: "Open", open: { url: h.url ?? page } },
          { label: "Done", send: app("submitted") },
        ],
      };
    case "captcha":
    case "account":
    case "finish": {
      const title = { captcha: "solve a captcha", account: `sign in once${host ? ` on ${host}` : ""}`, finish: "finish this one" }[h.kind];
      // The bubble has what happened, the screenshots, and the window itself (live.ts): solved on the phone.
      const waiting = h.state === "waiting";
      return {
        ...base,
        ...withBubble(base.id),
        title: `${a.company}: ${title}`,
        body: cut(`${a.title}${h.note ? `: ${h.note}` : ""}`, 300),
        actions: [{ label: "Do it here", open: "bubble" }, { label: "I applied myself", send: app("submitted") }],
        ...(waiting ? {} : { status: h.state === "open" ? "Its window is open" : "Opening its window…" }),
      };
    }
  }
}

export function newsNote(n: NewsRow): Note {
  const id = `${n.kind}:${n.id}`;
  const dismiss = send({ do: "dismiss", note: id, news: n.id });
  const base = { id, channel: "news" as const, title: cut(n.note.title, 120), body: cut(n.note.body, 500) };
  if (n.kind === "test") {
    return {
      ...base,
      ...withBubble(id),
      actions: [
        { label: "Got it", send: dismiss },
        ...(n.note.status ? [] : [{ label: "Reply…", input: { placeholder: "Say something" }, send: send({ do: "test", note: id, news: n.id }) }]),
        { label: "Bubble", open: "bubble" as const },
      ],
      ...(n.note.status ? { status: n.note.status } : {}),
    };
  }
  return {
    ...base,
    actions: [...(n.note.url ? [{ label: "Open", open: { url: n.note.url } }] : []), { label: "Dismiss", send: dismiss }],
    ...(n.note.url ? { tap: { url: n.note.url } } : {}),
  };
}

/** Every note that should be on the phone: questions, then applications waiting on you, then news. */
export function renderNotes(s: NoteSources, o: RenderOptions): Note[] {
  return [
    ...s.questions.map((q) => questionNote(q, o)),
    ...s.handoffs.map((a) => handoffNote(a, o)).filter((n): n is Note => n !== null),
    ...s.news.map(newsNote),
  ];
}
