import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { NoteSources, QuestionRow } from "./notes.ts";
import type { ServerFrame } from "./protocol.ts";
import { startPhoneServer, type PhoneServer } from "./server.ts";
import type { PhoneBackend } from "./store.ts";

/** The database as the phone server sees it, in memory. */
function fakeBackend() {
  const sources: NoteSources = { questions: [], handoffs: [], news: [] };
  const devices = new Map<string, { id: string; name: string }>();
  let code: string | null = "ABCD2345";
  const touched: string[] = [];
  const backend: PhoneBackend = {
    sources: async () => structuredClone(sources),
    ops: {
      answer: async (id) => {
        sources.questions = sources.questions.filter((q) => q.id !== id);
        return { requeued: 0 };
      },
      confirm: async () => true,
      retry: async () => {},
      handoff: async () => true,
      submitted: async () => {},
      dismiss: async (id) => {
        sources.news = sources.news.filter((n) => n.id !== id);
        return true;
      },
      reply: async () => true,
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
  return { backend, sources, devices, touched };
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
