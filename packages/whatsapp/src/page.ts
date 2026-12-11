/**
 * What runs inside WhatsApp Web: it listens to the page's own message collection and
 * hands each event to the worker through a DevTools binding. Read only: it never sends,
 * opens a chat, marks anything read or changes the page.
 *
 * Kept as a function so it typechecks; it's sent to the page as source (`PAGE_SCRIPT`),
 * so it can't use anything from outside its own body.
 */

/** A message as the worker gets it. */
export interface WaMessage {
  /** WhatsApp's id for it ("true_<chat>_<id>"): the same message is never recorded twice. */
  id: string;
  fromMe: boolean;
  /** The other side's number, digits only, international (5491112345678). */
  phone: string;
  /** Their name as WhatsApp shows it, when it does. */
  name: string | null;
  /** Unix seconds. */
  t: number;
  type: string;
  /** The text, or the caption, or "[image]"-style for media without one. */
  body: string;
  /** Sent ones: 0 pending, 1 server, 2 delivered, 3 read, 4 played; -1 failed. */
  ack: number | null;
}

export type WaEvent = { kind: "message"; message: WaMessage; live: boolean } | { kind: "ack"; id: string; phone: string; ack: number } | { kind: "ready"; chats: number };

/** Not something a person wrote: system notices, calls, protocol and encryption messages. */
export const NOT_A_MESSAGE = ["notification_template", "e2e_notification", "gp2", "protocol", "notification", "ciphertext", "call_log", "revoked", "pinned_message", "message_history_notice", "biz_content_placeholder", "unknown"];

/* eslint-disable @typescript-eslint/no-explicit-any */
function install(binding: string, skip: string[]) {
  const w = globalThis as any;
  if (w.__jfWhatsApp) return { installed: false, chats: w.__jfWhatsApp.chats() };
  const C = w.require("WAWebCollections");
  const ser = (x: any) => String(x?._serialized ?? x ?? "");
  const digits = (jid: string) => (/@c\.us$/.test(jid) ? jid.replace(/@.*/, "").replace(/\D/g, "") : "");

  /** The number behind a chat: @c.us is the number; @lid hides it behind the contact. Groups and status: none. */
  const phoneOf = (m: any): string => {
    const remote = ser(m.id?.remote);
    if (/@(g\.us|broadcast|newsletter)$/.test(remote) || remote === "status@broadcast") return "";
    if (/@c\.us$/.test(remote)) return digits(remote);
    const contact = C.Contact.get(remote);
    const viaContact = digits(ser(contact?.phoneNumber ?? contact?.attributes?.phoneNumber));
    if (viaContact) return viaContact;
    return m.id?.fromMe ? digits(ser(m.to)) : digits(ser(m.from));
  };

  const toMessage = (m: any) => {
    if (!m?.id || skip.includes(m.type)) return null;
    const phone = phoneOf(m);
    if (!phone) return null;
    const media = m.type !== "chat" ? `[${m.type}]` : "";
    return {
      id: String(m.id.toString()),
      fromMe: !!m.id.fromMe,
      phone,
      name: m.notifyName || C.Contact.get(ser(m.id.remote))?.name || null,
      t: Number(m.t) || 0,
      type: String(m.type),
      body: String((m.type === "chat" ? m.body : m.caption) || media || ""),
      ack: typeof m.ack === "number" ? m.ack : null,
    };
  };

  const emit = (e: unknown) => {
    try {
      w[binding](JSON.stringify(e));
    } catch {
      // The worker went away; it installs again when it reconnects.
    }
  };
  const onAdd = (m: any) => {
    // Loading older messages into a chat also "adds" them; only new ones are live.
    const message = toMessage(m);
    if (message) emit({ kind: "message", message, live: !!m.isNewMsg });
  };
  const onAck = (m: any) => {
    const message = toMessage(m);
    if (message?.fromMe && message.ack !== null) emit({ kind: "ack", id: message.id, phone: message.phone, ack: message.ack });
  };
  C.Msg.on("add", onAdd);
  C.Msg.on("change:ack", onAck);

  w.__jfWhatsApp = {
    chats: () => C.Chat.getModelsArray().length,
    /** Every message the page has loaded with these numbers, for catching up after a restart. */
    history: (phones: string[]) => {
      const wanted = new Set(phones);
      return C.Msg.getModelsArray()
        .map(toMessage)
        .filter((m: any) => m && wanted.has(m.phone));
    },
    stop: () => {
      C.Msg.off("add", onAdd);
      C.Msg.off("change:ack", onAck);
      delete w.__jfWhatsApp;
    },
  };
  return { installed: true, chats: C.Chat.getModelsArray().length };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Install the listener (once per page load). Evaluates to { installed, chats }. */
// `__name`: the helper esbuild (tsx, vitest) adds to named functions; the page has none.
export const installScript = (binding: string) =>
  `(() => { const __name = (f) => f; return (${install.toString()})(${JSON.stringify(binding)}, ${JSON.stringify(NOT_A_MESSAGE)}); })()`;

/** Messages already loaded for these numbers. */
export const historyScript = (phones: string[]) => `window.__jfWhatsApp ? window.__jfWhatsApp.history(${JSON.stringify(phones)}) : []`;

/** WhatsApp Web has finished loading its collections (it's past the QR and the loading screen). */
export const READY_SCRIPT = `(() => { try { const C = window.require && window.require("WAWebCollections"); return !!(C && C.Msg && C.Chat && C.Chat.getModelsArray().length); } catch { return false; } })()`;
