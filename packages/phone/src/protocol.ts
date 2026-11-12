/**
 * The phone protocol (PLAN-phone.md, "The protocol"): JSON text frames over one
 * WebSocket, each with `t` for its type. The server sends complete notes; the phone
 * renders them and sends back, verbatim, whatever the pressed action carries.
 */
import { z } from "zod";

export const PROTOCOL_VERSION = 1;

export interface NoteAction {
  label: string;
  /** Opaque to the app: sent back verbatim in `act.send`. */
  send?: Record<string, unknown>;
  /** A reply box (RemoteInput) instead of a plain button; what you type goes in `act.value`. */
  input?: { placeholder: string; choices?: string[] };
  /** Instead of sending: open this note's bubble, or a URL in the phone's browser. */
  open?: "bubble" | { url: string };
}

/** Everything Android needs to show one notification. */
export interface Note {
  /** Stable: "question:<id>", "confirm:<application id>", "news:<id>". */
  id: string;
  /** High vs default importance. */
  channel: "needs-you" | "news";
  title: string;
  body: string;
  /** Up to 3 (Android's limit), in order. */
  actions: NoteAction[];
  /** The note's bubble: a page on the server, fetched fresh when opened. */
  bubble?: { href: string };
  /** Tapping the notification body: "bubble" (default when there is one) or a URL. */
  tap?: "bubble" | { url: string };
  /** Shown under the body: "Sending…", "✅ Saved: Yes", an error. */
  status?: string;
}

/** Server → phone. */
export type ServerFrame =
  | { t: "hello"; v: number; server: string }
  | { t: "sync"; notes: Note[] }
  | { t: "show"; note: Note }
  | { t: "remove"; id: string }
  | { t: "result"; ref: string; ok: boolean; error?: string }
  | { t: "ping" };

/** Phone → server, checked before anything reads it. */
export const PhoneFrame = z.discriminatedUnion("t", [
  z.object({ t: z.literal("hello"), v: z.number().int(), device: z.string().max(200).optional(), app: z.string().max(50).optional() }),
  z.object({
    t: z.literal("act"),
    ref: z.string().min(1).max(100),
    send: z.record(z.string(), z.unknown()),
    value: z.string().max(5000).optional(),
  }),
  z.object({ t: z.literal("pong") }),
]);
export type PhoneFrame = z.infer<typeof PhoneFrame>;
export type ActFrame = Extract<PhoneFrame, { t: "act" }>;

/** A text frame from the phone, or null when it isn't one we understand. */
export function parsePhoneFrame(raw: string): PhoneFrame | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = PhoneFrame.safeParse(json);
  return parsed.success ? parsed.data : null;
}

/**
 * What an action's `send` can ask for (actions.ts). Every one names the note it came
 * from, so the reply can update that note.
 */
export const Send = z.discriminatedUnion("do", [
  z.object({ do: z.literal("answer"), note: z.string(), question: z.string(), value: z.string().optional() }),
  z.object({ do: z.literal("confirm"), note: z.string(), application: z.string() }),
  z.object({ do: z.literal("retry"), note: z.string(), application: z.string() }),
  z.object({ do: z.literal("handoff"), note: z.string(), application: z.string() }),
  z.object({ do: z.literal("submitted"), note: z.string(), application: z.string() }),
  z.object({ do: z.literal("dismiss"), note: z.string(), news: z.string() }),
  z.object({ do: z.literal("test"), note: z.string(), news: z.string() }),
]);
export type Send = z.infer<typeof Send>;
