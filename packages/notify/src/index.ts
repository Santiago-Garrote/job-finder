/**
 * Notifications as a port with adapters: the app says what happened (a `Notification`),
 * and every configured channel delivers it its own way. Channels are URLs, one per
 * adapter, listed in NOTIFY (space- or comma-separated):
 *
 *   ntfy://ntfy.sh/my-secret-topic     push to the ntfy app (ntfys:// for https on your own server)
 *   telegram://<bot token>@<chat id>   a Telegram bot message
 *   discord://<webhook id>/<token>     a Discord channel webhook (or the full https URL)
 *   slack://hooks.slack.com/services/… a Slack incoming webhook (or the full https URL)
 *   webhook+https://example.com/hook   the notification as JSON, for anything else
 *   desktop://                         a desktop notification on this machine (notify-send)
 *   log://                             the worker's log
 *
 * A failing channel never stops the others or the caller.
 */
import { execFile } from "node:child_process";

export interface Notification {
  /** What kind of thing happened, for adapters that tag or route by it. */
  event: "handoff" | "reply" | "summary" | "problem" | "test";
  title: string;
  message: string;
  /** Where to act on it (the app's page for that application). */
  url?: string;
  priority?: "low" | "default" | "high";
}

/** The port: one delivery channel. */
export interface Notifier {
  /** Channel name for logs and the settings page, with secrets left out. */
  name: string;
  send(n: Notification): Promise<void>;
}

export interface NotifyDeps {
  fetch: typeof fetch;
  /** Run a program without a shell (desktop notifications). */
  exec: (cmd: string, args: string[]) => Promise<void>;
  log: (line: string) => void;
}

const defaultDeps: NotifyDeps = {
  fetch: (...args) => fetch(...args),
  exec: (cmd, args) => new Promise((resolve, reject) => execFile(cmd, args, (e) => (e ? reject(e) : resolve()))),
  log: (line) => console.log(line),
};

async function post(deps: NotifyDeps, url: string, init: RequestInit) {
  const res = await deps.fetch(url, { method: "POST", ...init });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
}

const json = (body: unknown): RequestInit => ({ headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const plain = (n: Notification) => [n.title, n.message, n.url].filter(Boolean).join("\n");
/** HTTP headers must be Latin-1; ntfy reads RFC 2047 encoded words for the rest. */
const header = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`);

/** One adapter per URL scheme. Null when the URL isn't one of them. */
export function adapterFor(raw: string, deps: NotifyDeps = defaultDeps): Notifier | null {
  const url = raw.trim();
  let m: RegExpMatchArray | null;

  if ((m = url.match(/^ntfy(s?):\/\/([^/]+)\/([^/?#]+)$/i))) {
    const [, secure, host, topic] = m as unknown as [string, string, string, string];
    // ntfys:// is always https; plain ntfy:// is http only for a server on your network.
    const local = /^(localhost|127\.|192\.168\.|10\.)/.test(host);
    const endpoint = `${secure || !local ? "https" : "http"}://${host}/${topic}`;
    return {
      name: `ntfy (${host})`,
      send: (n) =>
        post(deps, endpoint, {
          headers: {
            Title: header(n.title),
            Priority: n.priority === "high" ? "high" : n.priority === "low" ? "low" : "default",
            Tags: n.event,
            ...(n.url ? { Click: n.url } : {}),
          },
          body: n.message,
        }),
    };
  }
  if ((m = url.match(/^telegram:\/\/([^@]+)@(-?\d+)$/i))) {
    const [, token, chat] = m;
    return {
      name: `telegram (chat ${chat})`,
      send: (n) => post(deps, `https://api.telegram.org/bot${token}/sendMessage`, json({ chat_id: chat, text: plain(n), disable_web_page_preview: true })),
    };
  }
  if ((m = url.match(/^discord:\/\/(\d+)\/([\w-]+)$/i)) || (m = url.match(/^https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/(\d+)\/([\w-]+)/i))) {
    const hook = `https://discord.com/api/webhooks/${m[1]}/${m[2]}`;
    return { name: "discord", send: (n) => post(deps, hook, json({ content: plain(n).slice(0, 2000) })) };
  }
  if ((m = url.match(/^slack:\/\/(.+)$/i)) || (m = url.match(/^https:\/\/(hooks\.slack\.com\/.+)$/i))) {
    const hook = `https://${m[1]!.replace(/^https?:\/\//, "")}`;
    return { name: "slack", send: (n) => post(deps, hook, json({ text: plain(n) })) };
  }
  if ((m = url.match(/^webhook\+(https?:\/\/.+)$/i))) {
    const hook = m[1]!;
    return { name: `webhook (${new URL(hook).host})`, send: (n) => post(deps, hook, json(n)) };
  }
  if (/^desktop:\/\/$/i.test(url)) {
    return {
      name: "desktop",
      send: (n) => deps.exec("notify-send", ["--app-name=job-finder", `--urgency=${n.priority === "high" ? "critical" : "normal"}`, n.title, [n.message, n.url].filter(Boolean).join("\n")]),
    };
  }
  if (/^log:\/\/$/i.test(url)) {
    return { name: "log", send: async (n) => deps.log(`notify: ${n.title}: ${n.message}${n.url ? ` (${n.url})` : ""}`) };
  }
  return null;
}

export interface NotifyResult {
  channel: string;
  ok: boolean;
  error?: string;
}

/** Every channel in a NOTIFY value, plus the entries that weren't recognised. */
export function parseChannels(config: string | undefined, deps: NotifyDeps = defaultDeps) {
  const entries = (config ?? "").split(/[\s,]+/).filter(Boolean);
  const channels: Notifier[] = [];
  const unknown: string[] = [];
  for (const e of entries) {
    const a = adapterFor(e, deps);
    if (a) channels.push(a);
    // Only the scheme: the rest may hold a token.
    else unknown.push(e.split("://")[0] + "://…");
  }
  return { channels, unknown };
}

/** Fan a notification out to every channel; failures are reported, never thrown. */
export function createNotifier(config: string | undefined, deps: NotifyDeps = defaultDeps) {
  const { channels, unknown } = parseChannels(config, deps);
  return {
    channels: channels.map((c) => c.name),
    unknown,
    async notify(n: Notification): Promise<NotifyResult[]> {
      const results = await Promise.allSettled(channels.map((c) => c.send(n)));
      return results.map((r, i) => ({
        channel: channels[i]!.name,
        ok: r.status === "fulfilled",
        ...(r.status === "rejected" ? { error: r.reason instanceof Error ? r.reason.message : String(r.reason) } : {}),
      }));
    },
  };
}

export type AppNotifier = ReturnType<typeof createNotifier>;
