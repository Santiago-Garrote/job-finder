import { describe, expect, it } from "vitest";
import { createNotifier, parseChannels, type Notification, type NotifyDeps } from "./index.ts";

function fakeDeps(fail?: RegExp) {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  const execs: string[][] = [];
  const logs: string[] = [];
  const deps: NotifyDeps = {
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: (init.headers ?? {}) as Record<string, string>, body: String(init.body) });
      return fail?.test(url) ? new Response("nope", { status: 500 }) : new Response("ok");
    }) as typeof fetch,
    exec: async (cmd, args) => void execs.push([cmd, ...args]),
    log: (l) => void logs.push(l),
  };
  return { deps, calls, execs, logs };
}

const n: Notification = {
  event: "handoff",
  title: "Nubank: solve the captcha",
  message: "Everything is filled in; solve the captcha and submit.",
  url: "http://localhost:3000/applications/1",
  priority: "high",
};

describe("notify", () => {
  it("parses channels and hides what it doesn't recognise without leaking tokens", () => {
    const { channels, unknown } = parseChannels("ntfy://ntfy.sh/jf-topic, telegram://123:abc@-100200 log:// pager://secret@x", fakeDeps().deps);
    expect(channels.map((c) => c.name)).toEqual(["ntfy (ntfy.sh)", "telegram (chat -100200)", "log"]);
    expect(unknown).toEqual(["pager://…"]);
  });

  it("each adapter speaks its service's format", async () => {
    const f = fakeDeps();
    const notifier = createNotifier(
      [
        "ntfy://ntfy.sh/jf-topic",
        "ntfy://192.168.1.10:8080/jf",
        "telegram://123:abc@42",
        "https://discord.com/api/webhooks/1/tok",
        "slack://hooks.slack.com/services/A/B/C",
        "webhook+https://example.com/hook",
        "desktop://",
        "log://",
      ].join(" "),
      f.deps,
    );
    const results = await notifier.notify(n);
    expect(results.every((r) => r.ok)).toBe(true);

    const [ntfy, ntfyLocal, telegram, discord, slack, webhook] = f.calls;
    expect(ntfy).toMatchObject({ url: "https://ntfy.sh/jf-topic", body: n.message });
    expect(ntfy!.headers).toMatchObject({ Title: n.title, Priority: "high", Click: n.url, Tags: "handoff" });
    expect(ntfyLocal!.url).toBe("http://192.168.1.10:8080/jf");
    expect(telegram!.url).toBe("https://api.telegram.org/bot123:abc/sendMessage");
    expect(JSON.parse(telegram!.body)).toMatchObject({ chat_id: "42" });
    expect(discord!.url).toBe("https://discord.com/api/webhooks/1/tok");
    expect(JSON.parse(slack!.body).text).toContain(n.title);
    expect(JSON.parse(webhook!.body)).toEqual(n);
    expect(f.execs[0]![0]).toBe("notify-send");
    expect(f.logs[0]).toContain(n.title);
  });

  it("a failing channel is reported and doesn't stop the others", async () => {
    const f = fakeDeps(/ntfy/);
    const results = await createNotifier("ntfy://ntfy.sh/t log://", f.deps).notify(n);
    expect(results).toEqual([
      { channel: "ntfy (ntfy.sh)", ok: false, error: "500 nope" },
      { channel: "log", ok: true },
    ]);
  });

  it("non-ASCII titles are encoded for ntfy's headers", async () => {
    const f = fakeDeps();
    await createNotifier("ntfy://ntfy.sh/t", f.deps).notify({ ...n, title: "Postulación lista" });
    expect(f.calls[0]!.headers.Title).toMatch(/^=\?UTF-8\?B\?/);
  });
});
