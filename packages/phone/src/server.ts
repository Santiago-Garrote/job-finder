/**
 * The phone server, run by the worker (PLAN-phone.md, "Server side"):
 *
 *   POST /phone/pair   a pairing code from Settings → a device token, given this once
 *   GET  /phone/ws     the phone's socket (Authorization: Bearer <token>)
 *   GET  /phone/app.apk   the app, to install from the phone (STORAGE_DIR/phone/app.apk)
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
import { handleAct } from "./actions.ts";
import { diffNotes } from "./diff.ts";
import { renderNotes, type RenderOptions } from "./notes.ts";
import { parsePhoneFrame, PROTOCOL_VERSION, type Note, type ServerFrame } from "./protocol.ts";
import { dbBackend, type PhoneBackend } from "./store.ts";
import type { Db } from "@jf/db";

export interface PhoneServerOptions {
  /** The database, or a backend standing in for it (tests). */
  db?: Db;
  backend?: PhoneBackend;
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

function refuse(socket: Duplex, status: 401 | 404) {
  socket.end(`HTTP/1.1 ${status} ${status === 401 ? "Unauthorized" : "Not Found"}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export async function startPhoneServer(o: PhoneServerOptions) {
  const backend = o.backend ?? (o.db ? dbBackend(o.db) : null);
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

  /** Notes from the database now; changes since the last check go to every ready phone. */
  const update = async () => {
    const notes = renderNotes(await backend.sources(), render);
    const { show, remove } = diffNotes(last, notes);
    broadcast([...remove.map((id): ServerFrame => ({ t: "remove", id })), ...show.map((note): ServerFrame => ({ t: "show", note }))]);
    last = notes;
    return notes;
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
    const out = await serial(async () => {
      const out = await handleAct(frame, { ops: backend.ops, current: (id) => last.find((n) => n.id === id) });
      sendTo(c, out.reply);
      broadcast(out.broadcast);
      // `last` is what the phones have: the settled note, minus a dismissed one.
      for (const f of out.broadcast) {
        if (f.t === "remove") last = last.filter((n) => n.id !== f.id);
        if (f.t === "show") last = last.map((n) => (n.id === f.note.id ? f.note : n));
      }
      return out;
    });
    const r = out.reply[0];
    o.log(`phone: ${String(frame.send.do)} ${r?.t === "result" && r.ok ? "done" : `failed: ${r?.t === "result" ? r.error : "?"}`}`);
  };

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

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
    if ((req.method === "GET" || req.method === "HEAD") && url.pathname === "/phone/app.apk") {
      void serveApk(req, res, o.apkPath ?? defaultApkPath());
      return;
    }
    json(res, 404, { error: "Not found" });
  });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://phone");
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
    if (![...clients].some((c) => c.ready)) return;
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
      wss.close();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

export type PhoneServer = Awaited<ReturnType<typeof startPhoneServer>>;
