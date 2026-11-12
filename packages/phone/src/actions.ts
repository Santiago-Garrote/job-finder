/**
 * What a pressed button or a sent reply does, keyed by its `send.do` (see notes.ts for
 * which note carries which). Each does what the web app's button for it does, then
 * answers with the frames to send back: `result` for the phone that asked, and the note
 * settled ("✅ Saved: Yes", no buttons) for every phone. The note itself goes away on the
 * server loop's next check, once its source has resolved.
 */
import { z } from "zod";
import { Send, type ActFrame, type Note, type ServerFrame } from "./protocol.ts";

/** What the actions change, as the web app does it (store.ts has the database version). */
export interface PhoneOps {
  /** Save it as a screening answer and re-queue what waited on it (answerPendingQuestion). */
  answer(questionId: string, value: string): Promise<{ requeued: number }>;
  /** "It went through" (confirmSubmitted by you); false when it was already settled. */
  confirm(applicationId: string): Promise<boolean>;
  /** "It didn't" or "Queue again" (the web app's retryApplication). */
  retry(applicationId: string): Promise<void>;
  /** Open it in a window on the computer (handoff → requested); false when it wasn't waiting. */
  handoff(applicationId: string): Promise<boolean>;
  /** You applied yourself (markApplicationSubmitted). */
  submitted(applicationId: string): Promise<void>;
  /** Drop a news or test note; false when it was already gone. */
  dismiss(newsId: string): Promise<boolean>;
  /** A reply to a test note, kept as its status. False when the note is gone. */
  reply(newsId: string, status: string): Promise<boolean>;
}

export interface ActContext {
  ops: PhoneOps;
  /** The note as the phones have it now, to settle it in place. */
  current: (noteId: string) => Note | undefined;
}

export interface ActOutcome {
  /** For the phone that sent it. */
  reply: ServerFrame[];
  /** For every phone (the settled note, or its removal). */
  broadcast: ServerFrame[];
}

class ActError extends Error {}

const settled = (note: Note | undefined, status: string): ServerFrame[] => (note ? [{ t: "show", note: { ...note, actions: [], status } }] : []);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

async function run(send: Send, value: string | undefined, ctx: ActContext): Promise<ServerFrame[]> {
  const note = ctx.current(send.note);
  const { ops } = ctx;
  switch (send.do) {
    case "answer": {
      // A button carries its value; a reply box's comes typed.
      const text = (send.value ?? value ?? "").trim();
      if (!text) throw new ActError("Write an answer first.");
      const { requeued } = await ops.answer(send.question, text);
      return settled(note, `✅ Saved: ${text}${requeued ? ` · ${plural(requeued, "application")} starting again` : ""}`);
    }
    case "confirm":
      if (!(await ops.confirm(send.application))) throw new ActError("It was already settled.");
      return settled(note, "✅ Marked sent");
    case "retry":
      await ops.retry(send.application);
      return settled(note, "🔁 Queued again; it runs within a minute");
    case "handoff":
      if (!(await ops.handoff(send.application))) throw new ActError("It isn't waiting for you any more.");
      return settled(note, "Opening on the computer…");
    case "submitted":
      await ops.submitted(send.application);
      return settled(note, "✅ Marked sent");
    case "dismiss":
      await ops.dismiss(send.news);
      return [{ t: "remove", id: send.note }];
    case "test": {
      const text = (value ?? "").trim();
      if (!text) throw new ActError("Write something first.");
      const status = `You said: ${text.slice(0, 200)}`;
      if (!(await ops.reply(send.news, status))) throw new ActError("That test note is gone.");
      // It stays until "Got it", showing what you said (as notes.ts renders it from now on).
      return note ? [{ t: "show", note: { ...note, status, actions: note.actions.filter((a) => !a.input) } }] : [];
    }
  }
}

/** Handle one `act` frame. Never throws: a failure is a `result` with its error. */
export async function handleAct(act: ActFrame, ctx: ActContext): Promise<ActOutcome> {
  const parsed = Send.safeParse(act.send);
  if (!parsed.success) {
    return { reply: [{ t: "result", ref: act.ref, ok: false, error: `Unknown action: ${z.prettifyError(parsed.error).slice(0, 200)}` }], broadcast: [] };
  }
  try {
    const frames = await run(parsed.data, act.value, ctx);
    return { reply: [{ t: "result", ref: act.ref, ok: true }], broadcast: frames };
  } catch (e) {
    return { reply: [{ t: "result", ref: act.ref, ok: false, error: e instanceof Error ? e.message : String(e) }], broadcast: [] };
  }
}
