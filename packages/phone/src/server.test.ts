import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { HandoffRow, NoteSources, QuestionRow } from "./notes.ts";
import type { ServerFrame } from "./protocol.ts";
import { startPhoneServer, type PhoneServer } from "./server.ts";
import type { PhoneBackend } from "./store.ts";
import { mkdtempSync, writeFileSync as writeFileSyncNode } from "node:fs";

/** The database as the phone server sees it, in memory. */
const shotFile = (() => {
  const dir = mkdtempSync(path.join(tmpdir(), "jf-shot-"));
  const file = path.join(dir, "01-site-captcha.png");
  writeFileSyncNode(file, "PNG");
  return file;
})();

/** A browser tab as the live view drives it: what it was asked to do, and frames on demand. */
function fakeTab() {
  const did: string[] = [];
  let onFrame: ((f: unknown) => void) | null = null;
  const cdp = {
    on: (_: string, f: (f: unknown) => void) => (onFrame = f),
    send: async (method: string) => {
      did.push(method);
      if (method === "Page.startScreencast") setTimeout(() => onFrame?.({ data: "AAAA", sessionId: 1, metadata: { deviceWidth: 1000, deviceHeight: 800 } }), 10);
      return {};
    },
    detach: async () => {},
  };
  const page = {
    context: () => ({ newCDPSession: async () => cdp }),
    mouse: { click: async (x: number, y: number) => void did.push(`click ${x},${y}`), wheel: async (_: number, dy: number) => void did.push(`wheel ${dy}`) },
    keyboard: { insertText: async (t: string) => void did.push(`type ${t}`), press: async (k: string) => void did.push(`key ${k}`) },
    goBack: async () => null,
  };
  return { page, did };
}

function fakeBackend() {
  const sources: NoteSources = { questions: [], handoffs: [], news: [] };
  const devices = new Map<string, { id: string; name: string }>();
  let code: string | null = "ABCD2345";
  const touched: string[] = [];
  const settle = (id: string) => (sources.handoffs = sources.handoffs.filter((h) => h.id !== id));
  const answers: string[] = [];
  const live = { windows: new Map<string, { page: () => never; close: () => Promise<void> }>(), opened: [] as string[] };
  const backend: PhoneBackend = {
    sources: async () => structuredClone(sources),
    question: async (id) => {
      const q = sources.questions.find((x) => x.id === id);
      return q ? { ...q, askers: [{ title: "Engineer", company: "Acme" }, { title: "Designer", company: "Initech" }] } : null;
    },
    draft: async (id) =>
      id === "q2" ? { answer: null, reason: "Only you can record a video." } : { answer: "I built <APIs> at Acme.", basis: "Acme experience" },
    application: async (id) => {
      const a = sources.handoffs.find((x) => x.id === id);
      return a
        ? {
            id,
            title: a.title,
            company: a.company,
            url: a.handoff.url,
            answers: [{ question: "Email", answer: "me@example.com" }],
            reason: "The site showed a captcha",
            kind: a.handoff.kind,
            screenshots: ["01-site-captcha.png"],
          }
        : null;
    },
    shot: async (id, file) => (sources.handoffs.some((h) => h.id === id) && file === "01-site-captcha.png" ? shotFile : null),
    live: {
      window: (id) => live.windows.get(id),
      open: async (id) => {
        live.opened.push(id);
        return sources.handoffs.some((h) => h.id === id);
      },
      waiting: async (id) => {
        const h = sources.handoffs.find((x) => x.id === id);
        return h ? { title: h.title, company: h.company, kind: h.handoff.kind } : null;
      },
    },
    ops: {
      answer: async (id, value) => {
        if (!sources.questions.some((q) => q.id === id)) throw new Error("That question was already answered.");
        answers.push(`${id}=${value}`);
        sources.questions = sources.questions.filter((q) => q.id !== id);
        return { requeued: 0 };
      },
      confirm: async (id) => (settle(id), true),
      retry: async (id) => void settle(id),
      handoff: async () => true,
      submitted: async () => {},
      dismiss: async (id) => {
        sources.news = sources.news.filter((n) => n.id !== id);
        return true;
      },
      reply: async (id, status) => {
        const n = sources.news.find((x) => x.id === id);
        if (n) n.note = { ...n.note, status };
        return !!n;
      },
    },
    pair: async (c, name) => {
      if (c !== code) return null;
      code = null;
      const token = `tok-${devices.size + 1}`;
      devices.set(token, { id: `dev-${devices.size + 1}`, name });
      return { id: devices.get(token)!.id, token };
    },
    device: async (token) => devices.get(token) ?? null,
    touch: async (id) => void touched.push(id),
    prune: async () => {},
  };
  return { backend, sources, devices, touched, answers, live };
}

const question = (id: string, text = "Willing to relocate?"): QuestionRow => ({
  id,
  question: text,
  kind: "select",
  options: ["Yes", "No"],
  timesAsked: 1,
  jobTitle: "Engineer",
  company: "Acme",
});

/** A phone: its frames as they arrive, and a way to wait for the next unseen one that matches. */
function connect(port: number, token: string) {
  const frames: ServerFrame[] = [];
  const seen = new Set<number>();
  const waiters: { match: (f: ServerFrame) => boolean; resolve: (f: ServerFrame) => void }[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/phone/ws`, { headers: { authorization: `Bearer ${token}` } });
  ws.on("message", (data) => {
    const f = JSON.parse(data.toString()) as ServerFrame;
    frames.push(f);
    const w = waiters.find((x) => x.match(f));
    if (w) {
      seen.add(frames.length - 1);
      waiters.splice(waiters.indexOf(w), 1);
      w.resolve(f);
    }
  });
  const next = <T extends ServerFrame["t"]>(t: T, match: (f: Extract<ServerFrame, { t: T }>) => boolean = () => true) =>
    new Promise<Extract<ServerFrame, { t: T }>>((resolve, reject) => {
      const ok = (f: ServerFrame) => f.t === t && match(f as Extract<ServerFrame, { t: T }>);
      const i = frames.findIndex((f, i) => !seen.has(i) && ok(f));
      if (i >= 0) {
        seen.add(i);
        return resolve(frames[i] as Extract<ServerFrame, { t: T }>);
      }
      const timer = setTimeout(() => reject(new Error(`no ${t} frame; got ${JSON.stringify(frames)}`)), 3000);
      waiters.push({ match: ok, resolve: (f) => (clearTimeout(timer), resolve(f as Extract<ServerFrame, { t: T }>)) });
    });
  const opened = new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.once("error", reject);
  });
  const send = (f: unknown) => ws.send(JSON.stringify(f));
  return { ws, frames, next, opened, send };
}

let server: PhoneServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

async function start() {
  const fake = fakeBackend();
  server = await startPhoneServer({ backend: fake.backend, port: 0, host: "127.0.0.1", log: () => {}, appUrl: "http://jf.local", name: "test", loopMs: 50, pingMs: 60_000 });
  const pair = async (code: string) =>
    fetch(`http://127.0.0.1:${server!.port}/phone/pair`, { method: "POST", body: JSON.stringify({ code, device: "Pixel 8" }) });
  return { ...fake, port: server.port, pair };
}

describe("phone server", () => {
  it("pairs once with the current code, and only then lets the phone in", async () => {
    const s = await start();
    expect((await s.pair("WRONG")).status).toBe(403);
    const res = await s.pair("ABCD2345");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string; device: string; server: string };
    expect(body).toMatchObject({ token: "tok-1", device: "dev-1", server: "test" });
    expect((await s.pair("ABCD2345")).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${s.port}/phone/pair`, { method: "POST", body: "nope" })).status).toBe(400);

    await expect(connect(s.port, "not-a-token").opened).rejects.toThrow("401");
    const phone = connect(s.port, body.token);
    await phone.opened;
    expect(s.touched).toEqual(["dev-1"]);
    phone.ws.close();
  });

  it("hello → sync, then show and remove as the rows change", async () => {
    const s = await start();
    s.devices.set("tok", { id: "dev", name: "Pixel" });
    s.sources.questions.push(question("q1"));
    const phone = connect(s.port, "tok");
    await phone.opened;
    phone.send({ t: "hello", v: 1, device: "Pixel", app: "dev" });

    expect(await phone.next("hello")).toEqual({ t: "hello", v: 1, server: "test" });
    const sync = await phone.next("sync");
    expect(sync.notes.map((n) => n.id)).toEqual(["question:q1"]);

    // A new question appears in the database: it's shown.
    s.sources.questions.push(question("q2", "Expected salary?"));
    expect((await phone.next("show")).note.id).toBe("question:q2");

    // Answered somewhere else (the web app): it's removed.
    s.sources.questions = s.sources.questions.filter((q) => q.id !== "q1");
    expect(await phone.next("remove")).toEqual({ t: "remove", id: "question:q1" });

    // Nothing changed: nothing more is sent.
    const count = phone.frames.length;
    await new Promise((r) => setTimeout(r, 200));
    expect(phone.frames.length).toBe(count);
    phone.ws.close();
  });

  it("an answer from the phone: result, the saved note on every phone, then its removal", async () => {
    const s = await start();
    s.devices.set("a", { id: "dev-a", name: "A" });
    s.devices.set("b", { id: "dev-b", name: "B" });
    s.sources.questions.push(question("q1"));
    const a = connect(s.port, "a");
    const b = connect(s.port, "b");
    await Promise.all([a.opened, b.opened]);
    a.send({ t: "hello", v: 1 });
    b.send({ t: "hello", v: 1 });
    await Promise.all([a.next("sync"), b.next("sync")]);

    a.send({ t: "act", ref: "r81", send: { do: "answer", note: "question:q1", question: "q1", value: "Yes" } });
    expect(await a.next("result")).toEqual({ t: "result", ref: "r81", ok: true });
    for (const phone of [a, b]) {
      expect((await phone.next("show", (f) => f.note.id === "question:q1")).note).toMatchObject({ status: "✅ Saved: Yes", actions: [] });
    }
    await Promise.all([a.next("remove"), b.next("remove")]);
    expect(b.frames.some((f) => f.t === "result")).toBe(false);
    a.ws.close();
    b.ws.close();
  });

  it("pings; a phone removed in Settings is dropped at the next one", async () => {
    const fake = fakeBackend();
    server = await startPhoneServer({ backend: fake.backend, port: 0, host: "127.0.0.1", log: () => {}, name: "test", loopMs: 50, pingMs: 100 });
    fake.devices.set("tok", { id: "dev", name: "Pixel" });
    const phone = connect(server.port, "tok");
    await phone.opened;
    await phone.next("ping");
    phone.send({ t: "pong" });
    await new Promise((r) => setTimeout(r, 30));
    expect(fake.touched).toEqual(["dev", "dev"]);

    fake.devices.delete("tok");
    const closed = new Promise<number>((r) => phone.ws.once("close", (code) => r(code)));
    expect(await closed).toBe(4001);
  });

  it("serves the built app at /phone/app.apk, and 404 until there is one", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "jf-apk-"));
    const apkPath = path.join(dir, "app.apk");
    server = await startPhoneServer({ backend: fakeBackend().backend, port: 0, host: "127.0.0.1", log: () => {}, name: "test", apkPath });
    const url = `http://127.0.0.1:${server.port}/phone/app.apk`;
    try {
      expect((await fetch(url)).status).toBe(404);
      await writeFile(apkPath, "PK\x03\x04 not really an apk");
      const res = await fetch(url);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/vnd.android.package-archive");
      expect(res.headers.get("content-disposition")).toContain("job-finder.apk");
      expect(await res.text()).toBe("PK\x03\x04 not really an apk");
      expect((await fetch(url, { method: "HEAD" })).headers.get("content-length")).toBe("22");
      expect((await fetch(url, { method: "POST" })).status).toBe(404);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("a frame it can't read is ignored, and the socket stays up", async () => {
    const s = await start();
    s.devices.set("tok", { id: "dev", name: "Pixel" });
    const phone = connect(s.port, "tok");
    await phone.opened;
    phone.send({ t: "launch" });
    phone.ws.send("not json");
    phone.send({ t: "hello", v: 1 });
    expect((await phone.next("sync")).notes).toEqual([]);
    phone.ws.close();
  });
});

describe("bubbles", () => {
  const confirmRow = (id: string): HandoffRow => ({
    id,
    title: "Backend Engineer",
    company: "Acme",
    handoff: { kind: "confirm", url: "https://jobs.acme.com/1", note: "", state: "waiting", at: "2026-11-12T10:00:00Z" },
  });

  async function bubbleServer() {
    const s = await start();
    s.devices.set("tok-secret", { id: "dev", name: "Pixel" });
    const base = `http://127.0.0.1:${s.port}`;
    const page = (noteId: string, headers: Record<string, string> = { cookie: "theme=dark; jf_phone=tok-secret" }) =>
      fetch(`${base}/phone/bubble/${encodeURIComponent(noteId)}`, { headers });
    return { ...s, base, page };
  }

  /** A bubble page's socket: the fragments it gets, and a way to wait for the next one. */
  function bubbleSocket(port: number, noteId: string, headers: Record<string, string> = { cookie: "jf_phone=tok-secret" }) {
    const got: string[] = [];
    let read = 0;
    const waiters: ((f: string) => void)[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/phone/bubble/${encodeURIComponent(noteId)}/ws`, { headers });
    ws.on("message", (data) => {
      got.push(data.toString());
      const w = waiters.shift();
      if (w) w(got[read++]!);
    });
    const next = () =>
      new Promise<string>((resolve, reject) => {
        if (read < got.length) return resolve(got[read++]!);
        const timer = setTimeout(() => reject(new Error(`no fragment; got ${JSON.stringify(got)}`)), 3000);
        waiters.push((f) => (clearTimeout(timer), resolve(f)));
      });
    const opened = new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
      ws.once("error", reject);
    });
    // As htmx's WebSocket extension sends a form: its fields, plus HEADERS.
    const submit = (send: Record<string, unknown>, value?: string) =>
      ws.send(JSON.stringify({ send: JSON.stringify(send), ...(value === undefined ? {} : { value }), HEADERS: { "HX-Request": "true" } }));
    return { ws, got, next, opened, submit };
  }

  it("the page needs the token, as the app's cookie or the bearer header, and never shows it", async () => {
    const s = await bubbleServer();
    s.sources.questions.push(question("q1"));
    const res = await s.page("question:q1");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("content-security-policy")).toContain("script-src 'self'");
    const body = await res.text();
    expect(body).toContain("Willing to relocate?");
    expect(body).not.toContain("tok-secret");
    expect((await s.page("question:q1", { authorization: "Bearer tok-secret" })).status).toBe(200);
    expect((await s.page("question:q1", {})).status).toBe(401);
    expect((await s.page("question:q1", { cookie: "jf_phone=nope" })).status).toBe(401);
    expect((await fetch(`${s.base}/phone/bubble/a/b`)).status).toBe(404);

    await expect(bubbleSocket(s.port, "question:q1", {}).opened).rejects.toThrow("401");
    await expect(bubbleSocket(s.port, "question:q1", { authorization: "Bearer nope" }).opened).rejects.toThrow("401");
    // Another site's page can't use the phone's cookie.
    await expect(bubbleSocket(s.port, "question:q1", { cookie: "jf_phone=tok-secret", origin: "https://evil.example" }).opened).rejects.toThrow("403");
    const ok = bubbleSocket(s.port, "question:q1", { cookie: "jf_phone=tok-secret", origin: s.base });
    await ok.opened;
    ok.ws.close();
  });

  it("serves htmx, its WebSocket extension, the CSS and the script with their types", async () => {
    const s = await bubbleServer();
    for (const [file, type, sample] of [
      ["htmx.min.js", "text/javascript; charset=utf-8", "htmx"],
      ["ws.js", "text/javascript; charset=utf-8", "ws-connect"],
      ["bubble.css", "text/css; charset=utf-8", "prefers-color-scheme"],
      ["bubble.js", "text/javascript; charset=utf-8", "JobFinder.done"],
    ] as const) {
      const res = await fetch(`${s.base}/phone/static/${file}`);
      expect(res.status, file).toBe(200);
      expect(res.headers.get("content-type")).toBe(type);
      expect(await res.text()).toContain(sample);
    }
    for (const bad of ["nope.js", "..%2Fserver.ts", "constructor", "toString"]) {
      expect((await fetch(`${s.base}/phone/static/${bad}`)).status, bad).toBe(404);
    }
  });

  it("an answer from the bubble: saved, the note settled then removed on the phone, and the page done", async () => {
    const s = await bubbleServer();
    s.sources.questions.push(question("q1"));
    const phone = connect(s.port, "tok-secret");
    await phone.opened;
    phone.send({ t: "hello", v: 1 });
    await phone.next("sync");

    const b = bubbleSocket(s.port, "question:q1");
    await b.opened;
    b.submit({ do: "answer", note: "question:q1", question: "q1" }, "Yes");
    const done = await b.next();
    expect(done).toContain('<div id="page" hx-swap-oob="true" data-done="1">');
    expect(done).toContain("✅ Saved: Yes");
    expect(s.answers).toEqual(["q1=Yes"]);
    // The phone: as from the notification (minus the result: it didn't ask), settled, then gone.
    expect((await phone.next("show")).note).toMatchObject({ id: "question:q1", status: "✅ Saved: Yes", actions: [] });
    expect(await phone.next("remove")).toEqual({ t: "remove", id: "question:q1" });
    expect(phone.frames.some((f) => f.t === "result")).toBe(false);
    // Its own answer only, not the loop's "done" as well.
    await new Promise((r) => setTimeout(r, 150));
    expect(b.got).toHaveLength(1);
    b.ws.close();
    phone.ws.close();
  });

  it("Write with AI: the draft goes in the box to check, nothing is saved; no answer says why", async () => {
    const s = await bubbleServer();
    s.sources.questions.push({ ...question("q1", "Describe a project"), kind: "textarea", options: [] }, { ...question("q2", "Video link"), kind: "text", options: [] });
    const page = await (await s.page("question:q1")).text();
    expect(page).toContain("Write with AI");
    expect(page).toContain('data-busy="Writing…"');
    const b = bubbleSocket(s.port, "question:q1");
    await b.opened;
    b.submit({ do: "draft", note: "question:q1", question: "q1" });
    const drafted = await b.next();
    expect(drafted).toContain(">I built &lt;APIs&gt; at Acme.</textarea>");
    expect(drafted).toContain("AI draft from your profile: Acme experience");
    expect(drafted).toContain("Write it again");
    expect(drafted).not.toContain("data-done");
    expect(s.answers).toEqual([]);
    b.submit({ do: "draft", note: "question:q1", question: "q2" });
    expect(await b.next()).toContain("That isn&#39;t this note&#39;s.");
    b.ws.close();

    const b2 = bubbleSocket(s.port, "question:q2");
    await b2.opened;
    b2.submit({ do: "draft", note: "question:q2", question: "q2" });
    expect(await b2.next()).toContain("No answer from your profile: Only you can record a video.");
    b2.ws.close();
  });

  it("an action that fails, or isn't the page's note, answers with the error and changes nothing", async () => {
    const s = await bubbleServer();
    s.sources.questions.push(question("q1"));
    const b = bubbleSocket(s.port, "question:q1");
    await b.opened;
    b.submit({ do: "answer", note: "question:q1", question: "q1" }, "   ");
    expect(await b.next()).toBe('<p id="error" class="error" role="alert" hx-swap-oob="true">Write an answer first.</p>');
    b.submit({ do: "dismiss", note: "news:n1", news: "n1" });
    expect(await b.next()).toContain("That isn&#39;t this note&#39;s.");
    b.ws.send("not json");
    expect(await b.next()).toContain("couldn&#39;t be read");
    b.submit({ do: "launch", note: "question:q1" });
    expect(await b.next()).toContain("Unknown action");
    expect(s.answers).toEqual([]);
    b.ws.close();
  });

  it("captcha: the bubble shows what happened and the screenshot, served signed in, and opens the live view here", async () => {
    const s = await bubbleServer();
    s.sources.handoffs.push({ ...confirmRow("app1"), id: "11111111-1111-1111-1111-111111111111", handoff: { ...confirmRow("app1").handoff, kind: "captcha" } });
    const id = "11111111-1111-1111-1111-111111111111";
    const body = await (await s.page(`captcha:${id}`)).text();
    expect(body).toContain("Solve a captcha");
    expect(body).toContain("The site showed a captcha");
    expect(body).toContain(`href="/phone/live/${id}"`);
    expect(body).toContain(`src="/phone/shot/${id}/01-site-captcha.png"`);
    const shot = await fetch(`${s.base}/phone/shot/${id}/01-site-captcha.png`, { headers: { cookie: "jf_phone=tok-secret" } });
    expect(shot.status).toBe(200);
    expect(shot.headers.get("content-type")).toBe("image/png");
    expect((await fetch(`${s.base}/phone/shot/${id}/01-site-captcha.png`)).status).toBe(401);
    expect((await fetch(`${s.base}/phone/shot/${id}/..%2Fsecret.png`, { headers: { cookie: "jf_phone=tok-secret" } })).status).toBe(404);
    const live = await (await fetch(`${s.base}/phone/live/${id}`, { headers: { cookie: "jf_phone=tok-secret" } })).text();
    expect(live).toContain("Solve the captcha");
    expect(live).toContain(`data-socket="/phone/live/${id}/ws"`);
  });

  it("live view: asks for the window, streams its frames, and plays taps, scrolls and typing on it", async () => {
    const s = await bubbleServer();
    const id = "22222222-2222-2222-2222-222222222222";
    s.sources.handoffs.push({ ...confirmRow("x"), id, handoff: { ...confirmRow("x").handoff, kind: "captcha" } });
    await expect(
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${s.port}/phone/live/${id}/ws`);
        ws.once("unexpected-response", (_req, res) => resolve(res.statusCode));
        ws.once("open", () => reject(new Error("opened without the token")));
      }),
    ).resolves.toBe(401);

    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/phone/live/${id}/ws`, { headers: { cookie: "jf_phone=tok-secret" } });
    const got: { t: string; w?: number }[] = [];
    const next = (t: string) =>
      new Promise<{ t: string; w?: number }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no ${t}; got ${JSON.stringify(got)}`)), 4000);
        const look = () => {
          const m = got.find((x) => x.t === t);
          if (m) {
            clearTimeout(timer);
            resolve(m);
          } else setTimeout(look, 20);
        };
        look();
      });
    ws.on("message", (d) => got.push(JSON.parse(d.toString())));
    await new Promise((r) => ws.once("open", r));
    await next("opening");
    expect(s.live.opened).toEqual([id]);
    // The worker opens the window: frames start.
    const tab = fakeTab();
    s.live.windows.set(id, { page: () => tab.page as never, close: async () => void s.live.windows.delete(id) });
    expect(await next("frame")).toMatchObject({ t: "frame", w: 1000 });
    ws.send(JSON.stringify({ t: "tap", x: 0.5, y: 0.25 }));
    ws.send(JSON.stringify({ t: "scroll", dy: 300 }));
    ws.send(JSON.stringify({ t: "text", text: "hello" }));
    ws.send(JSON.stringify({ t: "key", key: "Enter" }));
    ws.send(JSON.stringify({ t: "key", key: "rm -rf" }));
    await new Promise((r) => setTimeout(r, 200));
    expect(tab.did.filter((d) => !d.startsWith("Page."))).toEqual(["click 500,200", "wheel 300", "type hello", "key Enter"]);
    // Sent: the window closes and it's no longer waiting.
    s.live.windows.delete(id);
    s.sources.handoffs = [];
    expect(await next("done")).toEqual({ t: "done" });
    ws.close();
  });

  it("confirm: the page has what was sent and both buttons; It went through settles it", async () => {
    const s = await bubbleServer();
    s.sources.handoffs.push(confirmRow("app1"));
    const body = await (await s.page("confirm:app1")).text();
    expect(body).toContain("Did it go through?");
    expect(body).toContain("me@example.com");
    expect(body).toContain("It went through");
    expect(body).toContain("It didn&#39;t");
    const b = bubbleSocket(s.port, "confirm:app1");
    await b.opened;
    b.submit({ do: "confirm", note: "confirm:app1", application: "app1" });
    const done = await b.next();
    expect(done).toContain("data-done");
    expect(done).toContain("✅ Marked sent");
    b.ws.close();
  });

  it("test: a reply updates the page in place; Got it closes it", async () => {
    const s = await bubbleServer();
    s.sources.news.push({ id: "t1", kind: "test", note: { title: "Test from Settings", body: "Hi" } });
    const page = await (await s.page("test:t1")).text();
    expect(page).toContain('ws-connect="/phone/bubble/test%3At1/ws"');
    expect(page).toContain('placeholder="Say something"');
    const b = bubbleSocket(s.port, "test:t1");
    await b.opened;
    b.submit({ do: "test", note: "test:t1", news: "t1" }, "<b>hey</b>");
    const updated = await b.next();
    expect(updated).toContain("You said: &lt;b&gt;hey&lt;/b&gt;");
    expect(updated).not.toContain("data-done");
    expect(updated).not.toContain("Say something");
    b.submit({ do: "dismiss", note: "test:t1", news: "t1" });
    expect(await b.next()).toContain("data-done");
    b.ws.close();
  });

  it("done somewhere else: an open bubble is told, and a page for a gone note is done at once", async () => {
    const s = await bubbleServer();
    s.sources.questions.push(question("q1"));
    const b = bubbleSocket(s.port, "question:q1");
    await b.opened;
    await server!.check();
    s.sources.questions = [];
    // The loop runs while a bubble is open, phone or not.
    expect(await b.next()).toContain("data-done");
    expect(await (await s.page("question:q1")).text()).toContain("data-done");
    b.ws.close();
  });
});
