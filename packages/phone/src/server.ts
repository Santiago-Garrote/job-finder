/**
 * The phone server, run by the worker (PLAN-phone.md, "Server side"):
 *
 *   POST /phone/pair   a pairing code from Settings → a device token, given this once
 *   GET  /phone/ws     the phone's socket (Authorization: Bearer <token>)
 *   GET  /phone/bubble/<note id>      a note's bubble page (bubble.ts)
 *   GET  /phone/bubble/<note id>/ws   that page's own htmx socket while it's open
 *   GET  /phone/static/<file>         htmx, its WebSocket extension, the pages' CSS and script
 *   GET  /phone/app.apk   the app, to install from the phone (STORAGE_DIR/phone/app.apk)
 *
 * Bubbles take the device token as the `jf_phone` cookie (the app's WebView sets it) or
 * the bearer header; it never goes in a URL or a page.
 *
 * One loop, every few seconds, works out the notes from the database and sends each
 * phone what changed (`show` / `remove`); a phone that says `hello` gets the whole set
 * (`sync`). Changes from the worker, the web app and the mail watcher all reach the
 * phones this way: none of them need to know about phones.
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { hostname } from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { storageDir } from "@jf/apply";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";
import { handleAct, type ActOutcome } from "./actions.ts";
import { bubblePage, doneFragment, errorFragment, messagePage, pageFragment, staticFiles, type BubbleView } from "./bubble.ts";
import { attachLive, livePage } from "./live.ts";
import { diffNotes } from "./diff.ts";
import { renderNotes, type RenderOptions } from "./notes.ts";
import { parsePhoneFrame, PROTOCOL_VERSION, type ActFrame, type Note, type ServerFrame } from "./protocol.ts";
import { dbBackend, type PhoneBackend, type PhoneLlm } from "./store.ts";
import type { Db } from "@jf/db";

export interface PhoneServerOptions {
  /** The database, or a backend standing in for it (tests). */
  db?: Db;
  backend?: PhoneBackend;
  /** For "Write with AI" on a question's bubble (with `db`). */
  llm?: PhoneLlm;
  /** 0 picks a free port (tests); see `port` on the result. */
  port: number;
  host?: string;
  log: (line: string) => void;
  /** The web app's address for links in notes (APP_URL). */
  appUrl?: string;
  /** The name the phone shows; this machine's by default. */
  name?: string;
  loopMs?: number;
  pingMs?: number;
  /** The APK served at /phone/app.apk; STORAGE_DIR/phone/app.apk by default. */
  apkPath?: string;
}

/** Where `pnpm phone:apk` (apps/android) puts the built app for the worker to serve. */
export const defaultApkPath = () => path.join(storageDir(), "phone", "app.apk");

/** The built app, streamed; 404 until one has been copied there. */
async function serveApk(req: IncomingMessage, res: ServerResponse, file: string) {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return json(res, 404, { error: "No app built yet: see apps/android/README.md." });
  res.writeHead(200, {
    "content-type": "application/vnd.android.package-archive",
    "content-length": info.size,
    "content-disposition": 'attachment; filename="job-finder.apk"',
    "cache-control": "no-store",
  });
  if (req.method === "HEAD") return res.end();
  createReadStream(file)
    .on("error", () => res.destroy())
    .pipe(res);
}

interface Client {
  socket: WebSocket;
  deviceId: string;
  token: string;
  /** Said hello: gets the loop's changes. */
  ready: boolean;
  /** Answered the last ping. */
  alive: boolean;
}

const PRUNE_MS = 3_600_000;
const MAX_BODY = 10_000;

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      body += chunk;
      if (body.length > MAX_BODY) {
        reject(new Error("too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

const bearer = (req: IncomingMessage) => req.headers.authorization?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? null;

/** The cookie the app's WebView sets for bubbles (BubbleActivity). */
export const TOKEN_COOKIE = "jf_phone";

/** A bubble's token: the cookie, or the bearer header (curl, tests). */
function bubbleToken(req: IncomingMessage): string | null {
  const fromHeader = bearer(req);
  if (fromHeader) return fromHeader;
  for (const c of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = c.trim().split("=");
    if (k === TOKEN_COOKIE && v.length) return decodeURIComponent(v.join("="));
  }
  return null;
}

/** A browser's socket from another site can't act with the cookie (non-browser clients send no Origin). */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const host = new URL(origin).host;
    return host === req.headers.host || host === req.headers["x-forwarded-host"];
  } catch {
    return false;
  }
}

function refuse(socket: Duplex, status: 401 | 403 | 404) {
  const text = { 401: "Unauthorized", 403: "Forbidden", 404: "Not Found" }[status];
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** `/phone/bubble/<note id>` → the note id (and whether it's the page's socket); null for anything else. */
function bubblePath(pathname: string): { noteId: string; socket: boolean } | null {
  const m = pathname.match(/^\/phone\/bubble\/([^/]+)(\/ws)?$/);
  if (!m) return null;
  try {
    return { noteId: decodeURIComponent(m[1]!), socket: !!m[2] };
  } catch {
    return null;
  }
}

/** A form from a bubble, as htmx's WebSocket extension sends it: its fields (plus HEADERS, unused). */
const BubbleForm = z.object({ send: z.string().max(10_000), value: z.string().max(5000).optional() });

function parseBubbleForm(raw: string): { send: Record<string, unknown>; value?: string } | null {
  try {
    const form = BubbleForm.safeParse(JSON.parse(raw));
    if (!form.success) return null;
    const send = z.record(z.string(), z.unknown()).safeParse(JSON.parse(form.data.send));
    return send.success ? { send: send.data, ...(form.data.value === undefined ? {} : { value: form.data.value }) } : null;
  } catch {
    return null;
  }
}

function sendHtml(res: ServerResponse, status: number, body: string, req: IncomingMessage) {
  // Only this server's own scripts, styles and socket; forms never navigate (they go over the socket).
  const host = (req.headers.host ?? "").replace(/[^\w.:[\]-]/g, "");
  res
    .writeHead(status, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy": `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' ws://${host} wss://${host}; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
    })
    .end(req.method === "HEAD" ? undefined : body);
}

async function serveStatic(req: IncomingMessage, res: ServerResponse, name: string) {
  const f = Object.hasOwn(staticFiles, name) ? staticFiles[name] : undefined;
  if (!f) return json(res, 404, { error: "Not found" });
  const headers = { "content-type": f.type, "cache-control": "public, max-age=3600", "x-content-type-options": "nosniff" };
  if (f.body !== undefined) return res.writeHead(200, headers).end(req.method === "HEAD" ? undefined : f.body);
  const info = await stat(f.file!).catch(() => null);
  if (!info) return json(res, 404, { error: "Not found" });
  res.writeHead(200, { ...headers, "content-length": info.size });
  if (req.method === "HEAD") return res.end();
  createReadStream(f.file!)
    .on("error", () => res.destroy())
    .pipe(res);
}

/** A bubble page open on some phone (or browser), on its own socket. */
interface Bubble {
  socket: WebSocket;
  noteId: string;
  /** Running one of its forms: it gets that form's answer, not the loop's "done". */
  acting: boolean;
}

export async function startPhoneServer(o: PhoneServerOptions) {
  const backend = o.backend ?? (o.db ? dbBackend(o.db, o.llm) : null);
  if (!backend) throw new Error("startPhoneServer needs a db or a backend");
  const render: RenderOptions = { appUrl: (o.appUrl ?? process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "") };
  const name = o.name ?? hostname();
  const clients = new Set<Client>();
  /** The notes as every ready phone has them, after the last check. */
  let last: Note[] = [];

  const sendTo = (c: Client, frames: ServerFrame[]) => {
    for (const f of frames) if (c.socket.readyState === c.socket.OPEN) c.socket.send(JSON.stringify(f));
  };
  const broadcast = (frames: ServerFrame[]) => {
    if (frames.length) for (const c of clients) if (c.ready) sendTo(c, frames);
  };

  // Checks run one at a time, so `last` always matches what the phones were sent.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(f: () => Promise<T>): Promise<T> => {
    const next = queue.then(f, f);
    queue = next.catch(() => {});
    return next;
  };

  const bubbles = new Set<Bubble>();
  const toBubble = (b: Bubble, fragment: string) => {
    if (b.socket.readyState === b.socket.OPEN) b.socket.send(fragment);
  };

  /** Notes from the database now; changes since the last check go to every ready phone. */
  const update = async () => {
    const notes = renderNotes(await backend.sources(), render);
    const { show, remove } = diffNotes(last, notes);
    broadcast([...remove.map((id): ServerFrame => ({ t: "remove", id })), ...show.map((note): ServerFrame => ({ t: "show", note }))]);
    last = notes;
    // Done somewhere else (the notification, the web app…): an open bubble says so and closes.
    for (const b of bubbles) if (!b.acting && remove.includes(b.noteId)) toBubble(b, doneFragment("✅ Done"));
    return notes;
  };

  /** Run an action in line with the checks, so `last` stays what the phones were sent. */
  const act = (frame: ActFrame, replyTo?: Client) =>
    serial(async () => {
      const out = await handleAct(frame, { ops: backend.ops, current: (id) => last.find((n) => n.id === id) });
      if (replyTo) sendTo(replyTo, out.reply);
      broadcast(out.broadcast);
      // `last` is what the phones have: the settled note, minus a dismissed one.
      for (const f of out.broadcast) {
        if (f.t === "remove") last = last.filter((n) => n.id !== f.id);
        if (f.t === "show") last = last.map((n) => (n.id === f.note.id ? f.note : n));
      }
      return out;
    });
  const outcome = (out: ActOutcome) => {
    const r = out.reply[0];
    return r?.t === "result" ? r : { ok: false, error: "?" };
  };
  const check = () => serial(update);

  const onHello = (c: Client) =>
    serial(async () => {
      // Bring the others up to date first, then this one gets exactly that set.
      const notes = await update();
      c.ready = true;
      sendTo(c, [{ t: "hello", v: PROTOCOL_VERSION, server: name }, { t: "sync", notes }]);
    });

  const onMessage = async (c: Client, raw: string) => {
    const frame = parsePhoneFrame(raw);
    if (!frame) return o.log("phone: ignored a frame it couldn't read");
    if (frame.t === "pong") {
      c.alive = true;
      return backend.touch(c.deviceId);
    }
    if (frame.t === "hello") return onHello(c);
    // In line with the checks: a check already reading the database can't send the
    // note's removal before its "Saved", which would bring it back on the phone.
    const r = outcome(await act(frame, c));
    o.log(`phone: ${String(frame.send.do)} ${r.ok ? "done" : `failed: ${r.error}`}`);
  };

  /** What a bubble page shows for a note: the note as the phones have it, and what its kind needs from the database. */
  const bubbleView = async (noteId: string, note: Note | null, draft?: BubbleView["draft"]): Promise<BubbleView> => {
    const [kind, id = ""] = [noteId.slice(0, noteId.indexOf(":")), noteId.slice(noteId.indexOf(":") + 1)];
    return {
      noteId,
      note,
      appUrl: render.appUrl,
      question: note && kind === "question" ? await backend.question(id) : null,
      application: note && ["confirm", "captcha", "account", "finish"].includes(kind) ? await backend.application(id) : null,
      ...(draft ? { draft } : {}),
    };
  };

  /** The notes as they are now (a check, so the page and the phones agree). */
  const noteNow = async (noteId: string) => (await check()).find((n) => n.id === noteId) ?? null;

  let bubbleRefs = 0;
  /**
   * A form from a bubble: the same action as the note's button, run the same way (in line
   * with the checks, the settled note to every phone). Then a check at once, so the page
   * knows whether its note is done: it's removed from the phones as it would be on the
   * loop's next check, and the page says so and closes; otherwise it shows the note as it
   * is now.
   */
  const onBubbleMessage = async (b: Bubble, raw: string) => {
    const form = parseBubbleForm(raw);
    if (!form) return toBubble(b, errorFragment("That form couldn't be read. Reload the page."));
    if (form.send.note !== b.noteId) return toBubble(b, errorFragment("That isn't this note's."));
    if (form.send.do === "draft") return draftInBubble(b, String(form.send.question ?? ""));
    b.acting = true;
    try {
      const frame: ActFrame = { t: "act", ref: `bubble-${++bubbleRefs}`, send: form.send, ...(form.value === undefined ? {} : { value: form.value }) };
      const out = await act(frame);
      const r = outcome(out);
      o.log(`phone: ${String(form.send.do)} from a bubble ${r.ok ? "done" : `failed: ${r.error}`}`);
      if (!r.ok) return toBubble(b, errorFragment(r.error ?? "That didn't work."));
      const settled = out.broadcast.find((f): f is Extract<ServerFrame, { t: "show" }> => f.t === "show" && f.note.id === b.noteId)?.note;
      const note = await noteNow(b.noteId);
      toBubble(b, note ? pageFragment(await bubbleView(b.noteId, note)) : doneFragment(settled?.status ?? "✅ Done"));
    } finally {
      b.acting = false;
    }
  };

  /**
   * "Write with AI": the page again with the AI's answer in the box, for you to check and
   * save (or why there's none). Outside the checks' queue: the model takes seconds, and
   * nothing changes until you save.
   */
  const draftInBubble = async (b: Bubble, questionId: string) => {
    if (b.noteId !== `question:${questionId}`) return toBubble(b, errorFragment("That isn't this note's."));
    try {
      const draft = await backend.draft(questionId);
      o.log(`phone: draft from a bubble ${draft.answer === null ? "had no answer" : "done"}`);
      const note = last.find((n) => n.id === b.noteId) ?? null;
      toBubble(b, note ? pageFragment(await bubbleView(b.noteId, note, draft)) : doneFragment("✅ Done"));
    } catch (e) {
      o.log(`phone: draft from a bubble failed: ${e instanceof Error ? e.message : e}`);
      toBubble(b, errorFragment(e instanceof Error ? e.message : "The AI couldn't write one. Try again."));
    }
  };

  /** GET /phone/bubble/<note id>: the page, for a paired phone (its cookie) or the bearer token. */
  const serveBubble = async (req: IncomingMessage, res: ServerResponse, noteId: string) => {
    const token = bubbleToken(req);
    const device = token ? await backend.device(token).catch(() => null) : null;
    if (!device) return sendHtml(res, 401, messagePage("Not signed in", "Open this from the job-finder app on a paired phone."), req);
    const note = await noteNow(noteId);
    sendHtml(res, 200, bubblePage(await bubbleView(noteId, note)), req);
  };

  /** The paired phone a request comes from (the bubble cookie or the bearer header), or null. */
  const signedIn = async (req: IncomingMessage) => {
    const token = bubbleToken(req);
    return token ? await backend.device(token).catch(() => null) : null;
  };

  /** GET /phone/shot/<application id>/<file>: one of its screenshots. */
  const serveShot = async (req: IncomingMessage, res: ServerResponse, id: string, file: string) => {
    if (!(await signedIn(req))) return json(res, 401, { error: "Not signed in" });
    const where = await backend.shot(id, file);
    const info = where ? await stat(where).catch(() => null) : null;
    if (!where || !info?.isFile()) return json(res, 404, { error: "Not found" });
    res.writeHead(200, { "content-type": "image/png", "content-length": info.size, "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" });
    if (req.method === "HEAD") return res.end();
    createReadStream(where)
      .on("error", () => res.destroy())
      .pipe(res);
  };

  /** GET /phone/live/<application id>: the live view of its window. */
  const serveLive = async (req: IncomingMessage, res: ServerResponse, id: string) => {
    if (!(await signedIn(req))) return sendHtml(res, 401, messagePage("Not signed in", "Open this from the job-finder app on a paired phone."), req);
    const about = await backend.live.waiting(id);
    if (!about) return sendHtml(res, 200, messagePage("Nothing to do", "This application isn't waiting for you any more."), req);
    sendHtml(res, 200, livePage(id, about), req);
  };

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const liveWss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://phone");
    if (req.method === "POST" && url.pathname === "/phone/pair") {
      void (async () => {
        try {
          const body = JSON.parse(await readBody(req)) as { code?: unknown; device?: unknown };
          if (typeof body.code !== "string") return json(res, 400, { error: "Send the pairing code." });
          const paired = await backend.pair(body.code, typeof body.device === "string" ? body.device : "Phone");
          if (!paired) return json(res, 403, { error: "That code isn't valid any more. Make a new one in Settings → Phone." });
          o.log(`phone: paired a new device (${typeof body.device === "string" ? body.device : "Phone"})`);
          json(res, 200, { token: paired.token, device: paired.id, server: name, v: PROTOCOL_VERSION });
        } catch {
          json(res, 400, { error: "Couldn't read that." });
        }
      })();
      return;
    }
    const get = req.method === "GET" || req.method === "HEAD";
    if (get && url.pathname === "/phone/app.apk") {
      void serveApk(req, res, o.apkPath ?? defaultApkPath());
      return;
    }
    if (get && url.pathname.startsWith("/phone/static/")) {
      void serveStatic(req, res, url.pathname.slice("/phone/static/".length));
      return;
    }
    const shotMatch = get ? url.pathname.match(/^\/phone\/shot\/([0-9a-f-]{36})\/([^/]+)$/) : null;
    if (shotMatch) {
      void serveShot(req, res, shotMatch[1]!, decodeURIComponent(shotMatch[2]!)).catch(() => json(res, 500, { error: "Something went wrong" }));
      return;
    }
    const liveMatch = get ? url.pathname.match(/^\/phone\/live\/([0-9a-f-]{36})$/) : null;
    if (liveMatch) {
      void serveLive(req, res, liveMatch[1]!).catch(() => sendHtml(res, 500, messagePage("Something went wrong", "Try again in a moment."), req));
      return;
    }
    const bubble = get ? bubblePath(url.pathname) : null;
    if (bubble && !bubble.socket) {
      serveBubble(req, res, bubble.noteId).catch((e) => {
        o.log(`phone: bubble ${bubble.noteId} failed: ${e instanceof Error ? e.message : e}`);
        if (!res.headersSent) sendHtml(res, 500, messagePage("Something went wrong", "Try again in a moment."), req);
      });
      return;
    }
    json(res, 404, { error: "Not found" });
  });

  /** A bubble page's own socket: its forms in, fragments out. */
  const upgradeBubble = (req: IncomingMessage, socket: Duplex, head: Buffer, noteId: string) => {
    if (!sameOrigin(req)) return refuse(socket, 403);
    const token = bubbleToken(req);
    void (async () => {
      const device = token ? await backend.device(token).catch(() => null) : null;
      if (!device) return refuse(socket, 401);
      wss.handleUpgrade(req, socket, head, (ws) => {
        const b: Bubble = { socket: ws, noteId, acting: false };
        bubbles.add(b);
        ws.on("message", (data, isBinary) => {
          if (isBinary) return;
          onBubbleMessage(b, data.toString()).catch((e) => {
            o.log(`phone: bubble ${noteId}: ${e instanceof Error ? e.message : e}`);
            toBubble(b, errorFragment("Something went wrong. Try again."));
          });
        });
        ws.on("close", () => bubbles.delete(b));
        ws.on("error", () => {});
      });
    })();
  };

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://phone");
    const bubble = bubblePath(url.pathname);
    if (bubble?.socket) return upgradeBubble(req, socket, head, bubble.noteId);
    const live = url.pathname.match(/^\/phone\/live\/([0-9a-f-]{36})\/ws$/);
    if (live) {
      if (!sameOrigin(req)) return refuse(socket, 403);
      void (async () => {
        if (!(await signedIn(req))) return refuse(socket, 401);
        // Frames are big; input is small.
        liveWss.handleUpgrade(req, socket, head, (ws) => attachLive(ws, live[1]!, backend.live, o.log));
      })();
      return;
    }
    if (url.pathname !== "/phone/ws") return refuse(socket, 404);
    const token = bearer(req);
    void (async () => {
      const device = token ? await backend.device(token).catch(() => null) : null;
      if (!token || !device) return refuse(socket, 401);
      wss.handleUpgrade(req, socket, head, (ws) => {
        const c: Client = { socket: ws, deviceId: device.id, token, ready: false, alive: true };
        clients.add(c);
        o.log(`phone: ${device.name} connected`);
        void backend.touch(device.id).catch(() => {});
        ws.on("message", (data, isBinary) => {
          if (isBinary) return;
          onMessage(c, data.toString()).catch((e) => o.log(`phone: ${e instanceof Error ? e.message : e}`));
        });
        ws.on("close", () => {
          clients.delete(c);
          o.log(`phone: ${device.name} disconnected`);
        });
        ws.on("error", () => {});
      });
    })();
  });

  const loop = setInterval(() => {
    // Someone to tell: a phone, or an open bubble (which closes once its note is done).
    if (![...clients].some((c) => c.ready) && !bubbles.size) return;
    check().catch((e) => o.log(`phone: check failed: ${e instanceof Error ? e.message : e}`));
  }, o.loopMs ?? 3_000);

  // A ping a minute: phones that didn't answer the last one are gone, and a removed phone is dropped.
  const pings = setInterval(() => {
    for (const c of clients) {
      if (!c.alive) {
        c.socket.terminate();
        continue;
      }
      c.alive = false;
      void backend
        .device(c.token)
        .then((d) => (d ? sendTo(c, [{ t: "ping" }]) : c.socket.close(4001, "unpaired")))
        .catch(() => sendTo(c, [{ t: "ping" }]));
    }
  }, o.pingMs ?? 60_000);

  const prune = setInterval(() => void backend.prune().catch(() => {}), PRUNE_MS);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port, o.host, () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : o.port;
  o.log(`phone: listening on :${port}`);

  return {
    port,
    /** Run a check now instead of waiting for the loop. */
    check,
    connected: () => clients.size,
    async close() {
      clearInterval(loop);
      clearInterval(pings);
      clearInterval(prune);
      for (const c of clients) c.socket.terminate();
      for (const b of bubbles) b.socket.terminate();
      wss.close();
      liveWss.close();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

export type PhoneServer = Awaited<ReturnType<typeof startPhoneServer>>;
